use crate::{link::Link, ui::Dashboard};
use serde_json::{json, Value};
use std::time::{Duration, Instant};

#[derive(Default)]
pub struct Chat {
    phase: String,
    draft: String,
    symbols: bool,
    epoch: u64,
    revision: u64,
    pending: String,
    pair: Option<Instant>,
    hint: String,
}

impl Chat {
    pub fn join(&mut self, link: &Link) {
        self.phase = "pairing".into();
        self.pair = Some(Instant::now() + Duration::from_secs(3));
        link.send(json!({"type":"muse","action":"join"}));
    }
    pub fn hide(&mut self, ui: &Dashboard) {
        ui.set_viewing(false);
        ui.set_muse_view(Default::default());
        ui.set_editing(false);
        ui.set_draft("".into());
        ui.set_has_draft(false);
        self.draft.clear();
        self.hint.clear();
        self.revision = 0;
        self.epoch = 0;
        self.pending.clear();
        self.phase = "offline".into();
        self.pair = None;
        ui.set_phase("PC disconnected".into());
    }
    pub fn leave(&mut self, ui: &Dashboard, link: &Link) {
        link.send(json!({"type":"muse","action":"leave"}));
        self.hide(ui);
    }
    pub fn receive(&mut self, ui: &Dashboard, link: &Link, d: Value) {
        let phase = d["phase"].as_str().unwrap_or("private");
        let epoch = d["epoch"].as_u64().unwrap_or_default();
        if phase == "frame" {
            if epoch != self.epoch || epoch == 0 {
                return;
            }
            let rev = d["rev"].as_u64().unwrap_or_default();
            if let Some(image) = crate::model::uri(&d["frame"]) {
                if self.revision == 0 {
                    eprintln!("muse_view_ready=true");
                }
                // The original 352-pixel viewer stays usable until its next launch.
                let height =
                    ((800. * image.size().height as f32 / image.size().width.max(1) as f32).round()
                        as i32)
                        .clamp(1, 424);
                if ui.get_view_height() != height || self.revision == 0 {
                    ui.set_view_height(height);
                    eprintln!("muse_view_height={height}");
                }
                self.revision = rev;
                ui.set_muse_view(image);
                ui.set_viewing(true);
            }
            link.send(json!({"type":"muse","action":"ack","epoch":epoch,"rev":rev}));
            return;
        }
        if matches!(phase, "private" | "closed" | "opening-window" | "pairing")
            || epoch != self.epoch
        {
            self.hide(ui);
        }
        self.phase = phase.into();
        self.epoch = epoch;
        if phase == "pairing" {
            self.pair = Some(Instant::now() + Duration::from_secs(2));
        } else {
            self.pair = None;
        }
        if !self.pending.is_empty() && d["lastId"] == self.pending {
            self.pending.clear();
            self.draft.clear();
            self.hint = "Tap Send in Muse to finish".into();
        }
        if let Some(t) = d["transcript"].as_str() {
            self.draft = format!("{} {}", self.draft, t)
                .trim()
                .chars()
                .take(1200)
                .collect();
            self.hint.clear();
        }
        if d["error"] == "microphone" {
            self.hint = "No speech detected".into();
        }
    }
    pub fn tap(&mut self, link: &Link, x: f32, y: f32) {
        if self.phase != "idle" || self.revision == 0 {
            return;
        }
        self.hint.clear();
        link.send(json!({"type":"muse","action":"tap","epoch":self.epoch,"rev":self.revision,"x":x as i32,"y":y as i32}));
    }
    pub fn scroll(&self, link: &Link, by: i32) {
        if self.revision != 0 && by != 0 {
            link.send(
                json!({"type":"muse","action":"wheel","epoch":self.epoch,"delta":by.clamp(-5,5)}),
            );
        }
    }
    fn keyboard(&self, ui: &Dashboard) {
        let layout = if self.symbols {
            "1234567890-/:;()$&@#.,?!'\"_+=%"
        } else {
            "qwertyuiopasdfghjkl.zxcvbnm,?!"
        };
        let mut keys: Vec<slint::SharedString> =
            layout.chars().map(|c| c.to_string().into()).collect();
        for k in [
            if self.symbols { "ABC" } else { "123" },
            "Space",
            "Del",
            "Clear",
            "Done",
        ] {
            keys.push(k.into());
        }
        ui.set_keys(keys.as_slice().into());
    }
    pub fn action(&mut self, ui: &Dashboard, link: &Link, a: &str) {
        if a == "show" {
            link.send(json!({"type":"muse","action":"show"}));
            return;
        }
        if a == "mic" && ui.get_busy() {
            link.send(json!({"type":"muse","action":"cancel","epoch":self.epoch}));
            return;
        }
        if self.phase != "idle" || self.revision == 0 {
            return;
        }
        self.hint.clear();
        match a {
            "mic" => {
                link.send(json!({"type":"muse","action":"listen","epoch":self.epoch}));
                self.phase = "opening".into();
                ui.set_editing(false);
            }
            "edit" => {
                self.keyboard(ui);
                ui.set_editing(!ui.get_editing());
            }
            "insert" if !self.draft.trim().is_empty() => {
                self.pending = chrono::Utc::now().timestamp_micros().to_string();
                link.send(json!({"type":"muse","action":"insert","epoch":self.epoch,"id":self.pending,"text":self.draft}));
                ui.set_editing(false);
            }
            _ => {
                if let Some(k) = a.strip_prefix("key/") {
                    match k {
                        "123" | "ABC" => {
                            self.symbols = !self.symbols;
                            self.keyboard(ui);
                        }
                        "Done" => ui.set_editing(false),
                        "Del" => {
                            self.draft.pop();
                        }
                        "Clear" => self.draft.clear(),
                        _ if self.draft.encode_utf16().count() < 1200 => {
                            self.draft.push_str(if k == "Space" { " " } else { k })
                        }
                        _ => {}
                    }
                }
            }
        }
    }
    pub fn tick(&mut self, ui: &Dashboard, link: &Link) {
        if self.pair.is_some_and(|due| due <= Instant::now()) {
            self.join(link);
        }
        ui.set_busy(matches!(self.phase.as_str(), "opening" | "listening"));
        let status = match self.phase.as_str() {
            "opening" => "Starting PC dictation…",
            "listening" => "Listening on your PC…",
            "private" => "Sign in on your PC, then click “Share with Car Thing”.",
            "closed" => "The Muse window is closed. Open it on this PC.",
            "idle" if !self.hint.is_empty() => &self.hint,
            "idle" if self.revision == 0 => "Waiting for the Muse window…",
            "idle" => "",
            _ => "Connecting to Muse…",
        };
        ui.set_phase(status.into());
        ui.set_has_draft(!self.draft.trim().is_empty());
        ui.set_draft(
            self.draft
                .chars()
                .skip(
                    self.draft
                        .chars()
                        .count()
                        .saturating_sub(if ui.get_editing() { 60 } else { 39 }),
                )
                .collect::<String>()
                .into(),
        );
    }
}
