fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    // musl exports the dl functions from libc. Rust's self-contained sysroot
    // omits the empty libdl.a normally supplied by musl for -ldl compatibility.
    if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("musl") {
        let dir = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
        std::fs::write(dir.join("libdl.a"), b"!<arch>\n").unwrap();
        println!("cargo:rustc-link-search=native={}", dir.display());
    }
}
