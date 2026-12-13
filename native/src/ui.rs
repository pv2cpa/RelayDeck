slint::slint! {
component Label inherits Text {
    color:#f5f7ff; font-size:18px; horizontal-alignment:center;
    vertical-alignment:center; overflow:elide;
}
component Badge inherits Rectangle {
    in property <string> label;
    in property <bool> selected;
    in property <bool> danger;
    callback tap();
    border-radius:10px;
    background: hit.pressed ? #5273a3 : selected ? #f7db92 : danger ? #a62e40 : #2b395d;
    Label { text:root.label; color:root.selected ? #181820 : #ffffff; font-size:16px; font-weight:700; }
    hit := TouchArea { clicked=>{root.tap();} }
}
component Card inherits Rectangle {
    background:#18213d; border-color:#26335c; border-width:2px; border-radius:18px;
}

export struct Member { name:string, flags:string, speaking:bool, avatar:image, initial:string, has-avatar:bool }
export component Dashboard inherits Window {
    width:800px; height:480px; background:#0e1426;
    in property<bool> dusk;
    in property<image> ball;
    in property<image> lens;
    in property<[image]> arrows;
    in property<int> page;
    in property<bool> online;
    in property<string> clock;
    in property<string> date;
    in property<string> track:"Nothing playing";
    in property<string> artist:"Waiting for your PC";
    in property<image> art;
    in property<bool> has-art;
    in property<bool> playing;
    in property<float> progress;
    in property<string> xp;
    in property<string> elapsed;
    in property<string> duration;
    in property<string> channel:"Discord";
    in property<string> voice-status;
    in property<[Member]> roster;
    in property<bool> muted;
    in property<bool> deaf;
    in property<string> share:"Share";
    in property<string> volume;
    in property<string> lyric;
    in property<string> before;
    in property<string> after;
    in property<bool> ambient;
    in property<bool> synced;
    in property<bool> show-lyrics;
    in property<string> share-note;
    in property<bool> offline;
    in property<string> phase;
    in property<image> muse-view;
    in property<string> draft;
    in property<bool> busy;
    in property<bool> editing;
    in property<[string]> keys;
    in property<bool> viewing;
    in property<bool> has-draft;
    in property<int> view-height:424;
    callback action(string);
    private property<bool> big: page==3;
    if page!=2: Rectangle { x:0;y:0;width:800px;height:56px;background:root.dusk ? #54304c : #163749;
        Image { x:14px;y:10px;width:36px;height:36px;source:root.lens; }
        Label {x:62px;y:4px;width:160px;height:27px;text:root.clock;horizontal-alignment:left;font-size:21px;font-weight:700;}
        Label {x:63px;y:31px;width:160px;height:19px;text:root.date;horizontal-alignment:left;font-size:13px;color:#bedde0;}
        for tab[i] in ["HOME","VOICE","MUSE","MEDIA"]: Badge {
            x:255px + i*111px;y:8px;width:104px;height:40px;
            selected:root.page==i;label:tab;tap=>{root.action(tab);}
        }
        Rectangle {x:720px;y:23px;width:11px;height:11px;border-radius:6px;background:root.online ? #65f59a : #ffa780;}
        Label{x:734px;width:40px;text:"PC";font-size:16px;font-weight:700;}
    }
    if page==0 || big: Card {
        x:12px;y:68px;width:root.big ? 776px : 372px;height:400px;
        if root.big && root.synced: Badge {
            x:32px;y:335px;width:288px;height:44px;label:root.show-lyrics ? "Album art" : "Synced lyrics";
            tap=>{root.action("lyrics");}
        }
        artbox := Rectangle {
            x:root.big ? 32px : 98px; y:root.big ? 26px : 16px;
            width:root.big ? 288px : 176px;height:self.width;clip:true;border-radius:14px;
            if root.has-art && !(root.big && root.show-lyrics): Image {width:parent.width;height:parent.height;source:root.art;image-fit:contain;}
            if !root.has-art && !(root.big && root.show-lyrics): Image { width:parent.width*0.8;height:self.width;source:root.ball; }
            if root.big && root.show-lyrics: Rectangle {
                Label {x:0;y:8px;width:288px;height:62px;wrap:word-wrap;text:root.before;color:#9bacd2;font-size:17px;}
                Label {x:0;y:86px;width:288px;height:116px;wrap:word-wrap;text:root.lyric;font-size:22px;font-weight:700;}
                Label {x:0;y:218px;width:288px;height:62px;wrap:word-wrap;text:root.after;color:#9bacd2;font-size:17px;}
            }
            TouchArea {clicked=>{root.action("expand");}}
        }
        Rectangle {
            x:root.big ? 350px : 0px;y:root.big ? 26px : 202px;
            width:root.big ? 394px : 372px;height:root.big ? 288px : 190px;
            Label {x:11px;y:root.big ? 17px : 0px;width:parent.width - 22px;height:root.big ? 78px : 30px;
                text:root.track;font-weight:700;font-size:root.big ? 28px : 21px;wrap:root.big ? word-wrap : no-wrap;}
            Label {x:12px;y:root.big ? 106px : 34px;width:parent.width - 24px;height:root.big ? 50px : 24px;
                text:root.artist;font-size:root.big ? 20px : 16px;color:#b8c6ed;wrap:root.big ? word-wrap : no-wrap;}
            Rectangle { y:root.big ? 192px : 73px;width:root.big ? 310px : 274px;height:root.big ? 72px : 56px;
                for b[i] in ["prev","playpause","next"]: Rectangle {
                    width:root.big ? (i==1 ? 72px : 60px) : 56px;height:self.width;
                    x:(parent.width - self.width)/2 + (i - 1)*(root.big ? 120px : 105px);y:(parent.height - self.height)/2;
                    border-radius:self.width/2;background:hit.pressed ? #91b2ff : i==1 ? (root.dusk ? #ffbd91 : #7ce5c8) : #30416c;
                    if i==1 && root.playing: Rectangle {
                        width:19px;height:22px;background:#19223d;Rectangle{width:7px;background:root.dusk ? #ffbd91 : #7ce5c8;}
                    }
                    if i!=1 || !root.playing: Image {width:24px;height:24px;source:root.arrows[i];}
                    if i!=1: Rectangle{x:parent.width/2 + (i==0 ? -14px : 10px);y:(parent.height - 22px)/2;width:4px;height:22px;background:white;}
                    hit:=TouchArea{clicked=>{root.action(b);}}
                }
            }
        }
        Rectangle {
            x:root.big ? (root.synced ? 350px : 32px) : 22px;
            y:root.big ? 332px : 342px;
            width:root.big ? (root.synced ? 394px : 712px) : 328px;height:48px;
                Label{x:0;width:parent.width;height:30px;text:root.xp;color:#7ce5c8;font-size:14px;font-weight:700;}
                Label{x:0;width:parent.width;height:30px;text:root.elapsed;color:#bac8ed;font-size:14px;horizontal-alignment:left;}
                Label{x:0;width:parent.width;height:30px;text:root.duration;color:#bac8ed;font-size:14px;horizontal-alignment:right;}
                Rectangle {y:36px;height:9px;background:#0a1021;border-radius:5px;
                    Rectangle{x:0;width:root.progress*parent.width;border-radius:5px;background:root.dusk ? #ffbd91 : #7ce5c8;}
                }
        }
    }
    if page==0 || page==1: Card {
        x:root.page==0 ? 396px : 12px;y:68px;width:root.page==0 ? 392px : 776px;height:400px;
        Label{x:18px;y:12px;height:24px;width:parent.width - 36px;horizontal-alignment:left;color:#94abff;font-size:14px;font-weight:700;text:"DISCORD   /   VOICE";}
        Label{x:18px;y:38px;height:34px;width:parent.width - 36px;horizontal-alignment:left;font-weight:700;font-size:23px;text:root.channel;}
        if root.roster.length==0: Rectangle {
            y:94px;height:190px;
            for h[i] in [12,24,43,28,52,34,18,30,12]:Rectangle {
                x:parent.width/2 - 51px + 12px*i;y:65px - h*0.5px;width:7px;height:h*1px;border-radius:4px;background:#657ff1;
            }
            Label { y:104px;height:50px;text:root.voice-status;color:#b7c5eb;wrap:word-wrap; }
        }
        for person[i] in root.roster: Rectangle {
            x:14px;y:78px + 51px*i;width:parent.width - 28px;height:47px;border-radius:9px;
            background:person.speaking ? #1c4948 : #202c4e;
            Rectangle{x:6px;y:4px;width:39px;height:39px;clip:true;border-radius:20px;background:#455aa0;
                if person.has-avatar: Image {width:39px;height:39px;source:person.avatar;image-fit:cover;}
                if !person.has-avatar: Label{text:person.initial;}
            }
            Label{x:55px;width:parent.width - 160px;text:person.name;horizontal-alignment:left;}
            Label{x:parent.width - 103px;width:92px;text:person.flags;horizontal-alignment:right;color:person.speaking ? #78f4b5 : #f6ac9f;font-size:14px;}
        }
        if root.page==0: TouchArea {x:0;y:0;width:parent.width;height:330px;clicked=>{root.action("VOICE");}}
        if root.share-note!="":Rectangle {
            x:10px;y:256px;height:73px;width:parent.width - 20px;background:#10172c;border-radius:12px;
            Label {x:9px;width:parent.width - 18px;wrap:word-wrap;font-size:16px;text:root.share-note;}
        }
        for b[i] in [root.muted ? "Unmute" : "Mute",root.deaf ? "Undeaf" : "Deafen",root.share,"Leave"]:Badge {
            width:(parent.width - 46px)/4;height:49px;y:337px;x:14px + i*(self.width + 6px);
            danger:i==3; selected:(i==0 && root.muted)||(i==1 && root.deaf);label:b;
            tap=>{root.action(["mute","deafen","share","leave"][i]);}
        }
    }
    if page==2: Rectangle {
        x:0; y:0; width:800px; height:480px; background:#10172c;
        Rectangle { x:0; y:0; width:800px; height:56px; background:#131c32;
            Badge { x:8px; y:6px; width:96px; height:44px;
                label:root.editing ? "Done" : "Home";
                tap=>{root.action(root.editing ? "edit" : "HOME");}
            }
            if !root.has-draft || root.busy || root.editing: Rectangle {
                x:120px; width:root.busy ? 532px : 420px; height:56px;
                Rectangle{x:0; y:23px; width:10px; height:10px; border-radius:5px;
                    background:root.viewing ? #68e2ad : #ffbd62;}
                Label{x:21px; width:parent.width - 21px; height:56px;
                    horizontal-alignment:left; font-size:18px; font-weight:700;
                    text:root.editing ? "Draft" : root.viewing && root.phase!="" ? root.phase : "Muse";}
            }
            if root.viewing && root.has-draft && !root.busy && !root.editing: Badge {
                x:112px; y:6px; width:558px; height:44px; label:root.draft;
                tap=>{root.action("edit");}
            }
            if root.viewing && !root.busy && !root.has-draft && !root.editing: Badge {
                x:558px; y:6px; width:112px; height:44px; label:"Type"; tap=>{root.action("edit");}
            }
            if root.viewing && (!root.editing || root.has-draft): Badge {
                x:678px; y:6px; width:114px; height:44px;
                label:root.busy ? "Cancel" : root.has-draft ? "Insert" : "Mic";
                selected:!root.busy && root.has-draft; danger:root.busy;
                tap=>{root.action(root.has-draft && !root.busy ? "insert" : "mic");}
            }
        }
        if !root.viewing: Rectangle {
            x:0; y:56px; width:800px; height:424px;
            Label{x:36px;y:108px;width:728px;height:82px;wrap:word-wrap;text:root.phase;font-size:21px;}
            if root.online: Badge{x:262px;y:210px;width:276px;height:56px;selected:true;label:"Open on PC";tap=>{root.action("show");}}
        }
        if root.viewing && !root.editing: Image {
            x:0; y:56px + (424px - root.view-height*1px)/2; width:800px;
            height:root.view-height*1px; source:root.muse-view; image-fit:fill;
        }
        if root.viewing && root.editing: Rectangle {
            x:8px; y:64px; width:784px; height:408px;
            Label{x:12px;y:0px;width:760px;height:79px;
                text:root.draft=="" ? "Type your message" : root.draft;
                horizontal-alignment:left; font-size:22px; wrap:word-wrap;}
            for key[i] in root.keys: Badge {
                width:i==31 ? 309px : i==30 || i==32 || i==33 ? 111px : i==34 ? 118px : 73px;
                x:i<30 ? mod(i,10)*79px : i==30 ? 0px : i==31 ? 117px : i==32 ? 432px : i==33 ? 549px : 666px;
                height:74px; y:86px + floor(i/10)*81px; label:key;
                selected:key=="Done"; tap=>{root.action("key/" + key);}
            }
        }
    }
    if ambient:Rectangle {
        background:#10172c;
        Label{y:26px;height:40px;text:root.track;color:#7ce5c8;font-weight:700;}
        Label{x:28px;y:70px;width:744px;height:80px;text:root.before;color:#9bacd2;wrap:word-wrap;font-size:23px;}
        Label{x:25px;y:156px;width:750px;height:160px;text:root.lyric;wrap:word-wrap;font-size:34px;font-weight:700;}
        Label{x:28px;y:322px;width:744px;height:90px;text:root.after;color:#9bacd2;wrap:word-wrap;font-size:23px;}
        Rectangle{x:40px;y:448px;width:720px;height:6px;background:#303e60;Rectangle{x:0;width:root.progress*parent.width;background:root.dusk ? #ffbd91 : #7ce5c8;}}
        TouchArea{clicked=>{root.action("wake");}}
    }
    if offline: Rectangle {
        background:@linear-gradient(125deg,#10172c 0%,#183a48 100%);
        Label{y:182px;height:68px;text:"RelayDeck";font-size:48px;font-weight:700;}
        Label{y:256px;height:32px;text:"Waiting for your PC";color:#95e3d4;}
        TouchArea{clicked=>{root.action("wake");}}
    }
    if volume!="": Card {width:316px;height:95px;Label{text:root.volume;font-weight:700;font-size:26px;}}
}
}
