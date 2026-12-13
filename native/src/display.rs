use crate::Result;
use slint::platform::{
    software_renderer::{MinimalSoftwareWindow, RepaintBufferType, Rgb565Pixel},
    Platform, PlatformError, WindowAdapter,
};
use std::{
    fs::OpenOptions,
    os::fd::{AsFd, AsRawFd},
    rc::Rc,
    time::Instant,
};
use wayland_client::{
    delegate_noop,
    globals::{registry_queue_init, GlobalListContents},
    protocol::*,
    Connection, Dispatch, QueueHandle, WEnum,
};

pub enum Input {
    Focus,
    Key(u32, bool),
    Turn(i32),
    Down(f32, f32),
    Up(f32, f32),
    Blur,
}
pub struct Display {
    pub window: Rc<MinimalSoftwareWindow>,
    pub inputs: Vec<Input>,
    pub frames: u32,
    pub presented: bool,
    pub last_frame: Option<Instant>,
    surface: wl_surface::WlSurface,
    buffers: [wl_buffer::WlBuffer; 2],
    busy: [bool; 2],
    next: usize,
    memory: memmap2::MmapMut,
    touch: Option<(i32, f32, f32)>,
    devices: wl_seat::Capability,
}
const BYTES: usize = 800 * 480 * 2;
struct Backend(Rc<MinimalSoftwareWindow>);
impl Platform for Backend {
    fn create_window_adapter(&self) -> std::result::Result<Rc<dyn WindowAdapter>, PlatformError> {
        Ok(self.0.clone())
    }
}

impl Display {
    pub fn new() -> Result<(Self, wayland_client::EventQueue<Self>)> {
        let conn = Connection::connect_to_env()?;
        let (globals, queue) = registry_queue_init::<Self>(&conn)?;
        let q = queue.handle();
        let compositor: wl_compositor::WlCompositor = globals.bind(&q, 1..=4, ())?;
        let shell: wl_shell::WlShell = globals.bind(&q, 1..=1, ())?;
        let shm: wl_shm::WlShm = globals.bind(&q, 1..=1, ())?;
        let _: wl_seat::WlSeat = globals.bind(&q, 1..=5, ())?;
        let surface = compositor.create_surface(&q, ());
        let role = shell.get_shell_surface(&surface, &q, ());
        role.set_title("Car Thing".into());
        role.set_fullscreen(wl_shell_surface::FullscreenMethod::Default, 0, None);
        let path = format!("/dev/shm/carthing-{}", std::process::id());
        let file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .read(true)
            .open(&path)?;
        std::fs::remove_file(path)?;
        file.set_len((2 * BYTES) as u64)?;
        // Anonymous after unlink. Weston only reads a committed slot until Release.
        let memory = unsafe { memmap2::MmapMut::map_mut(&file)? };
        let pool = shm.create_pool(file.as_fd(), (2 * BYTES) as i32, &q, ());
        let buffers = std::array::from_fn(|i| {
            pool.create_buffer(
                (i * BYTES) as i32,
                800,
                480,
                1600,
                wl_shm::Format::Rgb565,
                &q,
                i,
            )
        });
        pool.destroy();
        let window = MinimalSoftwareWindow::new(RepaintBufferType::SwappedBuffers);
        slint::platform::set_platform(Box::new(Backend(window.clone())))?;
        let state = Self {
            window,
            inputs: vec![],
            frames: 0,
            presented: false,
            last_frame: None,
            surface,
            buffers,
            busy: [false; 2],
            next: 0,
            memory,
            touch: None,
            devices: wl_seat::Capability::empty(),
        };
        Ok((state, queue))
    }
    pub fn draw(&mut self, q: &QueueHandle<Self>, snapshot: Option<&str>) -> Result<()> {
        let i = self.next;
        if self.busy[i] {
            return Ok(());
        }
        let slot = &mut self.memory[i * BYTES..(i + 1) * BYTES];
        // Page-aligned mapping, even stride, all pixel bit patterns are valid.
        let (before, pixels, after) = unsafe { slot.align_to_mut::<Rgb565Pixel>() };
        assert!(before.is_empty() && after.is_empty() && pixels.len() == 800 * 480);
        if !self.window.draw_if_needed(|r| {
            r.render(pixels, 800);
        }) {
            return Ok(());
        }
        self.surface.attach(Some(&self.buffers[i]), 0, 0);
        self.surface.damage(0, 0, 800, 480);
        self.surface.frame(q, ());
        self.surface.commit();
        self.frames += 1;
        self.busy[i] = true;
        self.next = 1 - i;
        if let Some(path) = snapshot {
            let img = image::RgbImage::from_fn(800, 480, |x, y| {
                let p: slint::Rgb8Pixel = pixels[(y * 800 + x) as usize].into();
                image::Rgb([p.r, p.g, p.b])
            });
            img.save(path)?;
        }
        Ok(())
    }
    pub fn wait(
        queue: &mut wayland_client::EventQueue<Self>,
        wake: &std::os::unix::net::UnixStream,
        ms: i32,
    ) -> Result<()> {
        queue.flush()?;
        if let Some(guard) = queue.prepare_read() {
            let mut fds =
                [guard.connection_fd().as_raw_fd(), wake.as_raw_fd()].map(|fd| libc::pollfd {
                    fd,
                    events: libc::POLLIN,
                    revents: 0,
                });
            // poll borrows two live descriptors only for the duration of this call.
            let n = unsafe { libc::poll(fds.as_mut_ptr(), 2, ms) };
            if n < 0 {
                let e = std::io::Error::last_os_error();
                if e.kind() != std::io::ErrorKind::Interrupted {
                    return Err(e.into());
                }
            }
            if fds[0].revents != 0 {
                guard.read()?;
            }
            if fds[1].revents != 0 {
                let mut buf = [0; 512];
                std::io::Read::read(&mut &*wake, &mut buf)?;
            }
        }
        Ok(())
    }
}
delegate_noop!(Display: ignore wl_compositor::WlCompositor);
delegate_noop!(Display: ignore wl_surface::WlSurface);
delegate_noop!(Display: ignore wl_shell::WlShell);
delegate_noop!(Display: ignore wl_shm::WlShm);
delegate_noop!(Display: ignore wl_shm_pool::WlShmPool);

impl Dispatch<wl_registry::WlRegistry, GlobalListContents> for Display {
    fn event(
        _: &mut Self,
        _: &wl_registry::WlRegistry,
        _: wl_registry::Event,
        _: &GlobalListContents,
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
    }
}
macro_rules! event {
 ($mod:ident,$ty:ident,$data:ty,|$s:ident,$obj:ident,$e:ident,$d:ident,$qh:ident| $body:block)=>{
 impl Dispatch<$mod::$ty,$data> for Display {
 fn event($s:&mut Self,$obj:&$mod::$ty,$e:$mod::Event,$d:&$data,_:&Connection,$qh:&QueueHandle<Self>)$body
 }}
}
event!(wl_buffer, WlBuffer, usize, |s, _obj, _e, i, _q| {
    s.busy[*i] = false;
});
event!(wl_callback, WlCallback, (), |s, _obj, _e, _d, _q| {
    s.presented = true;
    s.last_frame = Some(Instant::now());
});
event!(
    wl_shell_surface,
    WlShellSurface,
    (),
    |_s, obj, e, _d, _q| {
        if let wl_shell_surface::Event::Ping { serial } = e {
            obj.pong(serial)
        }
    }
);
event!(wl_seat, WlSeat, (), |s, obj, e, _d, q| {
    if let wl_seat::Event::Capabilities {
        capabilities: WEnum::Value(c),
    } = e
    {
        use wl_seat::Capability as Cap;
        let new = c - s.devices;
        if new.contains(Cap::Touch) {
            obj.get_touch(q, ());
        }
        if new.contains(Cap::Keyboard) {
            obj.get_keyboard(q, ());
        }
        if new.contains(Cap::Pointer) {
            obj.get_pointer(q, ());
        }
        s.devices = c;
    }
});
event!(wl_touch, WlTouch, (), |s, _obj, e, _d, _q| {
    use wl_touch::Event::*;
    match e {
        Down { id, x, y, .. } if s.touch.is_none() => {
            s.touch = Some((id, x as _, y as _));
            s.inputs.push(Input::Down(x as _, y as _));
        }
        Motion { id, x, y, .. } if s.touch.is_some_and(|t| t.0 == id) => {
            s.touch = Some((id, x as _, y as _))
        }
        Up { id, .. } if s.touch.is_some_and(|t| t.0 == id) => {
            if let Some((_, x, y)) = s.touch.take() {
                s.inputs.push(Input::Up(x, y))
            }
        }
        Cancel => {
            s.touch = None;
            s.inputs.push(Input::Blur);
        }
        _ => {}
    }
});
event!(wl_keyboard, WlKeyboard, (), |s, _obj, e, _d, _q| {
    match e {
        wl_keyboard::Event::Enter { .. } => s.inputs.push(Input::Focus),
        wl_keyboard::Event::Key {
            key,
            state: WEnum::Value(v),
            ..
        } => s
            .inputs
            .push(Input::Key(key, v == wl_keyboard::KeyState::Pressed)),
        wl_keyboard::Event::Leave { .. } => s.inputs.push(Input::Blur),
        _ => {}
    }
});
event!(wl_pointer, WlPointer, (), |s, _obj, e, _d, _q| {
    if let wl_pointer::Event::Axis { value, .. } = e {
        if value != 0.0 {
            s.inputs.push(Input::Turn(if value > 0.0 { 1 } else { -1 }))
        }
    }
});
