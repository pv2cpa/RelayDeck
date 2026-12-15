use crate::{
    link::Link,
    ui::{Dashboard, Member},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use slint::{Model as _, Image, SharedPixelBuffer, SharedString};
use std::time::{Duration, Instant};

fn text(v: &Value) -> &str {
    v.as_str().unwrap_or("")
}
fn num(v: &Value) -> f64 {
    v.as_f64().unwrap_or(0.)
}
fn fmt(t: f64) -> String {
    let s = t as u64;
    format!("{}:{:02}", s / 60, s % 60)
}
fn picture(bytes: &[u8]) -> Option<Image> {
    let mut r = image::ImageReader::new(std::io::Cursor::new(bytes))
        .with_guessed_format()
        .ok()?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(2048);
    limits.max_image_height = Some(2048);
    limits.max_alloc = Some(24 << 20);
    r.limits(limits);
    let img = r.decode().ok()?.into_rgba8();
    Some(Image::from_rgba8(SharedPixelBuffer::clone_from_slice(
        img.as_raw(),
        img.width(),
        img.height(),
    )))
}
pub(crate) fn uri(v: &Value) -> Option<Image> {
    let payload = text(v).split_once(",")?.1;
    if payload.len() > 4 << 20 {
        return None;
    }
    picture(&STANDARD.decode(payload).ok()?)
}

pub struct Model {
    pub page: i32,
    pub online: bool,
    pub active: Instant,
    pub playing: bool,
    media: Value,
    credit: Value,
    lyrics: Value,
    members: Vec<(String, Member)>,
    offset: usize,
    updated: Instant,
    level: u32,
    last_track: String,
    level_until: Instant,
    listened: f64,
    offline_since: Instant,
    pub held: Option<Instant>,
    pub mixing: bool,
    volume_until: Instant,
    level_text: String,
    share_until: Instant,
    usage_due: Instant,
    lyric_tries: u8,
    lyric_due: Instant,
}
impl Model {
    pub fn new() -> Self {
        let now = Instant::now();
        Self {
            page: 0,
            online: false,
            active: now,
            playing: false,
            media: Value::Null,
            credit: Value::Null,
            lyrics: Value::Null,
            members: vec![],
            offset: 0,
            updated: now,
            level: 1,
            last_track: String::new(),
            level_until: now,
            listened: 0.,
            offline_since: now,
            held: None,
            mixing: false,
            volume_until: now,
            level_text: "Volume".into(),
            share_until: now,
            usage_due: now,
            lyric_tries: 0,
            lyric_due: now,
        }
    }
    fn member_list(&self, ui: &Dashboard) {
        ui.set_roster(
            self.members
                .iter()
                .skip(self.offset)
                .take(5)
                .map(|(_, m)| m.clone())
                .collect::<Vec<_>>()
                .as_slice()
                .into(),
        );
    }
    pub fn receive(&mut self, ui: &Dashboard, _link: &Link, mut event: Value) {
        let now = Instant::now();
        let mut d = event["data"].take();
        match text(&event["type"]) {
            "online" => {
                self.online = true;
                ui.set_online(true);
                ui.set_offline(false);
                eprintln!("companion connected");
                if self.page == 2 {
                    self.usage_due = now;
                }
            }
            "offline" => {
                if self.online {
                    self.offline_since = now;
                    self.listened += if self.playing {
                        self.updated.elapsed().as_secs_f64()
                    } else {
                        0.
                    };
                }
                self.online = false;
                ui.set_limits(Default::default());
                ui.set_freshness("Checking providers...".into());
                self.playing = false;
                ui.set_online(false);
                ui.set_playing(false);
                ui.set_ambient(false);
                self.held = None;
                self.mixing = false;
            }
            "media" => {
                if self.playing {
                    self.listened += self.updated.elapsed().as_secs_f64();
                }
                self.updated = now;
                self.playing = d["active"] == true && d["status"] == "Playing";
                ui.set_playing(self.playing);
                let changed = self.media["key"] != d["key"] || self.media["album"] != d["album"];
                if changed {
                    self.lyrics = Value::Null;
                    ui.set_show_lyrics(false);
                    self.lyric_tries = 0;
                    self.lyric_due = now;
                }
                if changed || d.get("art").is_some() {
                    let art = uri(&d["art"]);
                    ui.set_has_art(art.is_some());
                    ui.set_art(art.unwrap_or_default());
                }
                if d["active"] == true && num(&d["duration"]) > 0. && !text(&d["key"]).is_empty() {
                    let track = format!("{}|{}", text(&d["key"]), text(&d["album"]));
                    if !self.last_track.is_empty() && track != self.last_track {
                        self.level += 1;
                        self.level_until = now + Duration::from_millis(750);
                    }
                    self.last_track = track;
                }
                d["art"] = Value::Null;
                self.media = d;
                ui.set_track(
                    if self.media["active"] != true {
                        "Nothing playing"
                    } else {
                        text(&self.media["title"])
                    }
                    .into(),
                );
                self.artist(ui);
            }
            "mediaCredit" => {
                self.credit = d;
                self.artist(ui);
            }
            "lyrics" if self.matches(&d) => {
                self.lyrics = d;
                ui.set_show_lyrics(
                    self.lyrics["lines"]
                        .as_array()
                        .is_some_and(|a| !a.is_empty()),
                );
            }
            "discord" => {
                ui.set_muted(d["self"]["mute"] == true);
                ui.set_deaf(d["self"]["deaf"] == true);
                ui.set_channel(
                    d["channel"]["name"]
                        .as_str()
                        .unwrap_or("No voice channel")
                        .into(),
                );
                ui.set_voice_status(
                    if d["status"] == "ready" {
                        "Join a channel on Discord"
                    } else {
                        "Waiting for Discord"
                    }
                    .into(),
                );
                self.members.clear();
                for m in d["members"].as_array().into_iter().flatten() {
                    let name = text(&m["name"]);
                    let avatar = uri(&m["avatar"]);
                    let flags = if m["deaf"] == true {
                        "Deafened"
                    } else if m["mute"] == true {
                        "Muted"
                    } else {
                        ""
                    };
                    self.members.push((
                        text(&m["id"]).to_owned(),
                        Member {
                            name: name.into(),
                            flags: flags.into(),
                            speaking: m["speaking"] == true,
                            initial: name.chars().take(1).collect::<String>().into(),
                            has_avatar: avatar.is_some(),
                            avatar: avatar.unwrap_or_default(),
                        },
                    ));
                }
                self.offset = self.offset.min(self.members.len().saturating_sub(5));
                self.member_list(ui);
            }
            "speaking" => {
                if let Some((_, m)) = self.members.iter_mut().find(|(id, _)| id == text(&d["id"])) {
                    m.speaking = d["speaking"] == true;
                    self.member_list(ui);
                }
            }
            "volume" => {
                self.level_text = if d["available"] == true {
                    format!(
                        "Volume   {}%{}",
                        d["level"],
                        if d["muted"] == true {
                            "  ·  Muted"
                        } else {
                            ""
                        }
                    )
                } else {
                    "Volume unavailable".into()
                }
            }
            "voiceShare" => {
                ui.set_share_note(
                    match text(&d["status"]) {
                        "opened" => "Choose what to share in Discord on your PC.",
                        "stopped" => "Screen sharing stopped.",
                        "no-channel" => "Join a voice channel to share.",
                        "manual-stop" => "Click Stop Streaming in Discord on your PC.",
                        _ => "Open Discord on your PC to finish sharing.",
                    }
                    .into(),
                );
                self.share_until = now + Duration::from_secs(4);
            }
            "usage" if self.page == 2 => {
                let rows: Vec<_> = d["rows"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .take(7)
                    .map(|r| crate::ui::LimitRow {
                        provider: text(&r["provider"]).into(),
                        period: text(&r["period"]).into(),
                        left: num(&r["left"]).clamp(0., 1.) as f32,
                        amount: text(&r["amount"]).into(),
                        reset: text(&r["reset"]).into(),
                        stale: r["stale"] == true,
                    })
                    .collect();
                if ui.get_limits().row_count() != rows.len() { eprintln!("usage_rows={}", rows.len()); }
                ui.set_limits(rows.as_slice().into());
                ui.set_freshness(text(&d["status"]).into());
            }
            _ => {}
        }
    }
    fn matches(&self, d: &Value) -> bool {
        d["key"] == self.media["key"] && d["album"] == self.media["album"]
    }
    fn artist(&self, ui: &Dashboard) {
        let artist = if self.media["active"] != true {
            "A wild silence appeared!"
        } else if self.matches(&self.credit) && self.credit["credit"].is_string() {
            text(&self.credit["credit"])
        } else if text(&self.media["artist"]).is_empty() {
            text(&self.media["app"])
        } else {
            text(&self.media["artist"])
        };
        ui.set_artist(artist.into());
    }
    pub fn action(&mut self, ui: &Dashboard, link: &Link, a: &str) {
        self.active = Instant::now();
        if a == "wake" {
            ui.set_offline(false);
            ui.set_ambient(false);
            return;
        }
        if a == "lyrics" || (a == "expand" && self.page == 3 && ui.get_synced()) {
            ui.set_show_lyrics(!ui.get_show_lyrics());
            return;
        }
        let dest = match a {
            "HOME" => Some(0),
            "VOICE" => Some(1),
            "USAGE" => Some(2),
            "MEDIA" => Some(3),
            "expand" => Some(if self.page == 3 { 0 } else { 3 }),
            _ => None,
        };
        if let Some(dest) = dest {
            if dest == 2 {
                self.usage_due = Instant::now();
            }
            self.page = dest;
            ui.set_page(dest);
            ui.set_ambient(false);
            if self.offset != 0 {
                self.offset = 0;
                self.member_list(ui);
            }
            self.held = None;
            self.mixing = false;
            return;
        }
        if !self.online {
            return;
        }
        let kind = match a {
            "prev" | "next" | "playpause" => "media",
            "share" | "mute" | "deafen" | "leave" => "discord",
            "get" | "up" | "down" => "volume",
            "refresh" => {
                self.usage_due = Instant::now();
                return;
            }
            _ => return,
        };
        link.send(json!({"type":kind,"action":a}));
    }
    pub fn turn(&mut self, ui: &Dashboard, link: &Link, delta: i32) {
        if self.held.is_some() {
            self.mixing = true;
            self.action(ui, link, if delta > 0 { "up" } else { "down" });
        } else if self.page == 1 {
            self.offset = self
                .offset
                .saturating_add_signed(delta as isize)
                .min(self.members.len().saturating_sub(5));
            self.member_list(ui);
        } else if self.page == 2 {
            return;
        } else {
            self.action(ui, link, if delta > 0 { "next" } else { "prev" });
        }
    }
    pub fn key(&mut self, ui: &Dashboard, link: &Link, k: u32, down: bool) {
        let now = Instant::now();
        match (k, down) {
            (4, true) if self.page == 2 => self.action(ui, link, "refresh"),
            (2..=5, true) => self.action(
                ui,
                link,
                ["HOME", "VOICE", "USAGE", "MEDIA"][(k - 2) as usize],
            ),
            (1 | 14 | 158, true) => self.action(ui, link, "HOME"),
            (28 | 57, true) if self.held.is_none() => self.held = Some(now),
            (28 | 57, false) if self.held.take().is_some() => {
                if self.mixing {
                    self.mixing = false;
                    self.volume_until = now + Duration::from_millis(850);
                } else {
                    self.action(
                        ui,
                        link,
                        ["playpause", "mute", "refresh", "playpause"][self.page as usize],
                    );
                }
            }
            (103 | 105, true) => self.turn(ui, link, -1),
            (106 | 108, true) => self.turn(ui, link, 1),
            _ => {}
        }
    }
    pub fn screensaver(&mut self, ui: &Dashboard) {
        ui.set_offline(true);
    }
    pub fn tick(&mut self, ui: &Dashboard, link: &Link) {
        let now = Instant::now();
        static ZONE: std::sync::OnceLock<chrono_tz::Tz> = std::sync::OnceLock::new();
        let clock = chrono::Utc::now().with_timezone(ZONE.get_or_init(|| {
            option_env!("RELAY_TIMEZONE")
                .unwrap_or("UTC")
                .parse()
                .unwrap_or(chrono_tz::UTC)
        }));
        ui.set_clock(clock.format("%-I:%M %p").to_string().into());
        ui.set_date(clock.format("%a, %b %-d").to_string().into());
        if now >= self.share_until {
            ui.set_share_note("".into());
        }
        if self.held.is_some_and(|t| t.elapsed().as_millis() >= 350) && !self.mixing {
            self.mixing = true;
            self.action(ui, link, "get");
        }
        ui.set_volume(
            if self.mixing || now < self.volume_until {
                self.level_text.as_str()
            } else {
                ""
            }
            .into(),
        );
        if !self.online {
            if self.offline_since.elapsed().as_secs() >= 5 && self.active.elapsed().as_secs() >= 5 {
                self.screensaver(ui);
            }
            return;
        }
        if self.page == 2 {
            if now >= self.usage_due {
                link.send(json!({"type":"usage"}));
                self.usage_due = now + Duration::from_secs(30);
            }
            return;
        }
        if self.page == 1 {
            return;
        }
        let m = &self.media;
        let duration = num(&m["duration"]);
        let delta = if self.playing {
            self.updated.elapsed().as_secs_f64()
        } else {
            0.
        };
        let pos = (num(&m["position"]) + delta).clamp(0., duration.max(0.));
        ui.set_progress(if now < self.level_until {
            1.
        } else if duration > 0. {
            (pos / duration) as f32
        } else {
            0.
        });
        ui.set_xp(
            format!(
                "HP  ·  LV {}  ·  {}",
                self.level,
                fmt(self.listened + delta)
            )
            .into(),
        );
        ui.set_elapsed(fmt(pos).into());
        ui.set_duration(fmt(duration).into());
        let spotify = text(&m["app"]).to_lowercase().contains("spotify");
        if self.page == 3
            && spotify
            && self.lyric_tries < 3
            && now >= self.lyric_due
            && (self.lyrics.is_null() || self.lyrics["status"] == "unavailable")
        {
            link.send(json!({"type":"lyrics","action":"load"}));
            self.lyric_tries += 1;
            self.lyric_due = now + Duration::from_secs(30 * self.lyric_tries as u64);
        }
        let lines = self.lyrics["lines"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or(&[]);
        ui.set_synced(!lines.is_empty());
        let ambient = self.page == 3
            && self.held.is_none()
            && self.playing
            && !lines.is_empty()
            && self.active.elapsed().as_secs() >= 8;
        ui.set_ambient(ambient);
        if self.page == 3 && !lines.is_empty() {
            let idx = lines
                .partition_point(|l| num(&l["at"]) <= pos)
                .wrapping_sub(1);
            let line = |i: usize| -> SharedString {
                lines.get(i).map(|l| text(&l["text"])).unwrap_or("").into()
            };
            ui.set_before(line(idx.wrapping_sub(1)));
            ui.set_lyric(line(idx));
            ui.set_after(line(idx.wrapping_add(1)));
        }
    }
}
