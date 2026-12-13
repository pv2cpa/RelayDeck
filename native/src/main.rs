mod chat;
mod display;
mod icons;
mod link;
mod model;
mod ui;
use display::{Display, Input};
use slint::{
    platform::{PointerEventButton, WindowEvent},
    ComponentHandle,
};
use std::{
    cell::RefCell,
    rc::Rc,
    time::{Duration, Instant},
};
type Result<T = ()> = std::result::Result<T, Box<dyn std::error::Error>>;
fn main() -> Result {
    let start = Instant::now();
    let args: Vec<_> = std::env::args().collect();
    let seconds = args
        .get(1)
        .ok_or("specify a trial duration")?
        .parse::<u64>()?;
    let guarded = args.iter().any(|v| v == "--guarded");
    let mut data = false;
    let mut pulse = None;
    let mut pulse_ready = false;
    let bench = args.iter().any(|v| v == "--benchmark");
    let saver = args.iter().any(|v| v == "--saver");
    let snapshot = args.iter().any(|v| v == "--snapshot");
    let (mut screen, mut queue) = Display::new()?;
    let q = queue.handle();
    let ui = ui::Dashboard::new()?;
    ui.set_dusk(option_env!("RELAY_THEME") == Some("Dusk"));
    ui.set_lens(icons::disc(true));
    ui.set_ball(icons::disc(false));
    ui.set_arrows(
        [icons::arrow(0), icons::arrow(1), icons::arrow(2)]
            .as_slice()
            .into(),
    );
    screen.window.set_size(slint::PhysicalSize::new(800, 480));
    let actions = Rc::new(RefCell::new(Vec::new()));
    let pending = actions.clone();
    ui.on_action(move |s| pending.borrow_mut().push(s));
    let mut model = model::Model::new();
    let link = link::Link::start()?;
    ui.show()?;
    let mut first = false;
    let mut live = false;
    let mut step = 0;
    let mut next_test = start + Duration::from_millis(650);
    let mut sample = None;
    let mut captured = [false; 5];
    let mut touch = None;
    let mut ignore_up = false;
    let mut exit_hold: Option<Instant> = None;
    let mut focused = false;
    let mut expected = None;
    let mut samples = 0;
    let mut open_muse = args.iter().any(|arg| arg == "--muse");
    while (guarded && seconds == 0) || start.elapsed().as_secs() < seconds {
        queue.dispatch_pending(&mut screen)?;
        if screen.presented && !first {
            first = true;
            eprintln!("first_frame_ms={}", start.elapsed().as_millis());
        }
        if let (Some(t), Some(p)) = (sample, screen.last_frame) {
            if p >= t {
                samples += 1;
                eprintln!(
                    "tab_frame_ms={:.2}",
                    p.duration_since(t).as_secs_f64() * 1000.
                );
                sample = None;
            }
        }
        while let Ok(event) = link.inbox.try_recv() {
            if event["type"] == "media" {
                data = true;
            }
            model.receive(&ui, &link, event);
            if model.online && open_muse {
                open_muse = false;
                model.action(&ui, &link, "MUSE");
            }
        }
        slint::platform::update_timers_and_animations();
        if bench
            && step < 12
            && Instant::now() >= next_test
            && sample.is_none()
            && first
            && model.online
        {
            sample = Some(Instant::now());
            let dest = [1, 3, 2, 0][step % 4];
            expected = Some(dest);
            let x = if model.page == 2 {
                54.
            } else {
                307. + dest as f32 * 111.
            };
            screen
                .inputs
                .extend([Input::Down(x, 28.), Input::Up(x, 28.)]);
            next_test = Instant::now() + Duration::from_millis(160);
            step += 1;
        }
        let button = PointerEventButton::Left;
        for event in screen.inputs.drain(..) {
            let asleep = ui.get_offline() || ui.get_ambient();
            model.active = Instant::now();
            if asleep {
                model.action(&ui, &link, "wake");
                ignore_up = matches!(event, Input::Down(..));
                continue;
            }
            match event {
                Input::Focus => {
                    if !focused {
                        focused = true;
                        eprintln!("keyboard_focus=true");
                    }
                }
                Input::Key(2, d) => {
                    exit_hold = d.then(Instant::now);
                    model.key(&ui, &link, 2, d);
                }
                Input::Key(k, d) => model.key(&ui, &link, k, d),
                Input::Turn(v) => model.turn(&ui, &link, v),
                Input::Down(x, y) => {
                    ignore_up = false;
                    touch = Some((x, y));
                    if model.page != 2 && x > 705. && y < 56. {
                        exit_hold = Some(Instant::now());
                    }
                    ui.window().dispatch_event(WindowEvent::PointerPressed {
                        position: slint::LogicalPosition::new(x, y),
                        button,
                    });
                }
                Input::Up(x, y) if !ignore_up => {
                    exit_hold = None;
                    if let Some((start_x, old)) = touch.take() {
                        let height = ui.get_view_height() as f32;
                        let top = 56. + (424. - height) / 2.;
                        let view = top..(top + height);
                        if model.page == 2
                            && ui.get_viewing()
                            && !ui.get_editing()
                            && view.contains(&old)
                        {
                            ui.window().dispatch_event(WindowEvent::PointerReleased {
                                position: slint::LogicalPosition::new(-1., -1.),
                                button,
                            });
                            if (old - y).abs() > 22. {
                                model.chat.scroll(&link, ((old - y) / 32.).round() as i32);
                            } else if (start_x - x).abs() < 16. && view.contains(&y) {
                                // Both viewers use 800 x 352 logical input coordinates.
                                model.chat.tap(&link, x, (y - top) * 352. / height);
                            }
                            continue;
                        }
                        let swipe = (old - y).abs() > 42.
                            && matches!(model.page, 1 | 2)
                            && old > 120.
                            && old < 390.
                            && !ui.get_editing();
                        let position = if swipe {
                            slint::LogicalPosition::new(-1., -1.)
                        } else {
                            slint::LogicalPosition::new(x, y)
                        };
                        ui.window()
                            .dispatch_event(WindowEvent::PointerMoved { position });
                        ui.window()
                            .dispatch_event(WindowEvent::PointerReleased { position, button });
                        if swipe {
                            model.turn(&ui, &link, ((old - y) / 42.) as i32);
                        }
                    }
                }
                Input::Blur => {
                    exit_hold = None;
                    model.held = None;
                    model.mixing = false;
                    touch = None;
                    ui.window().dispatch_event(WindowEvent::PointerExited);
                }
                _ => {}
            }
        }
        for a in actions.borrow_mut().drain(..) {
            model.action(&ui, &link, a.as_str());
        }
        if let Some(wanted) = expected.take() {
            if model.page != wanted {
                return Err(format!("tab {} failed; got {}", wanted, model.page).into());
            }
        }
        if exit_hold.is_some_and(|t| t.elapsed() >= Duration::from_secs(2)) {
            eprintln!("fallback requested");
            break;
        }
        model.tick(&ui, &link);
        if saver && model.online {
            model.screensaver(&ui);
        }
        let page = if saver { 4 } else { model.page as usize };
        let save = snapshot
            && model.online
            && start.elapsed().as_millis() > 350
            && !captured[page]
            && page != 2;
        if save {
            screen.window.request_redraw();
            captured[page] = true;
        }
        let path = save.then(|| format!("/tmp/carthing-{page}.png"));
        screen.draw(&q, path.as_deref())?;
        if model.online && data && !live {
            eprintln!("connected_commit_ms={}", start.elapsed().as_millis());
            live = true;
        }
        if guarded && first && focused && model.online && data {
            pulse_ready = true;
        }
        if pulse_ready && pulse != Some(start.elapsed().as_secs() / 2) {
            if std::path::Path::new("/tmp/carthing.return").exists() {
                break;
            }
            pulse = Some(start.elapsed().as_secs() / 2);
            std::fs::write(
                "/tmp/carthing.pulse",
                format!("{}\n", start.elapsed().as_millis()),
            )?;
        }
        if step == 12 && sample.is_none() {
            eprintln!("navigation_done page={page} samples={samples}");
            step += 1;
        }
        let wait = if bench && step <= 12 {
            20
        } else if model.held.is_some() || exit_hold.is_some() {
            35
        } else if model.playing {
            180
        } else {
            800
        };
        let wait = slint::platform::duration_until_next_timer_update()
            .map(|d| d.as_millis().min(wait) as i32)
            .unwrap_or(wait as i32);
        Display::wait(&mut queue, &link.wake, wait)?;
    }
    if model.page == 2 {
        model.chat.leave(&ui, &link);
    }
    link.shutdown();
    eprintln!("finished frames={} online={}", screen.frames, model.online);
    Ok(())
}
