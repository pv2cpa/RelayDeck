use slint::{Image, SharedPixelBuffer};

// Slint's compact software renderer can't clip gradients to rounded corners or
// draw arbitrary paths. Build the few small transparent icons once, at startup.
fn icon(size: u32, paint: impl Fn(f32, f32) -> [u8; 4]) -> Image {
    let mut data = SharedPixelBuffer::<slint::Rgba8Pixel>::new(size, size);
    for (i, rgba) in data.make_mut_bytes().chunks_exact_mut(4).enumerate() {
        let unit = |v: u32| (v as f32 + 0.5) * 2. / size as f32 - 1.;
        rgba.copy_from_slice(&paint(unit(i as u32 % size), unit(i as u32 / size)));
    }
    Image::from_rgba8(data)
}
pub fn disc(lens: bool) -> Image {
    icon(if lens { 36 } else { 256 }, |x, y| {
        let radius = (x * x + y * y).sqrt();
        let alpha = ((1. - radius) * if lens { 17. } else { 125. }).clamp(0., 1.);
        let shine = ((x + 0.34).powi(2) + (y + 0.48).powi(2)).sqrt();
        let ink = [10., 16., 33.];
        let white = [248., 251., 255.];
        let rgb = if lens {
            if radius > 0.84 || shine < 0.16 {
                white
            } else {
                [30., 155. - 80. * y, 231. - 22. * y]
            }
        } else if radius < 0.09 {
            ink
        } else if radius < 0.37 {
            [124., 229., 200.]
        } else if (radius * 35.).sin() > 0.5 {
            [53., 73., 101.]
        } else {
            [32., 46., 76.]
        };
        let factor = if lens {
            1.
        } else {
            (1. - 0.24 * (x + y - 0.4).max(0.)).max(0.7)
        };
        let mut pixel = [0; 4];
        for i in 0..3 {
            pixel[i] = (rgb[i] * factor) as u8;
        }
        pixel[3] = (alpha * 255.) as u8;
        pixel
    })
}
pub fn arrow(index: usize) -> Image {
    icon(24, |x, y| {
        let x = if index == 0 { -x } else { x };
        if x >= -0.7 && x <= 0.95 - 1.85 * y.abs() {
            if index == 1 {
                [24, 33, 61, 255]
            } else {
                [255; 4]
            }
        } else {
            [0; 4]
        }
    })
}
