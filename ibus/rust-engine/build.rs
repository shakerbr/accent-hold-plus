fn main() {
    // Link directly against versioned runtime shared objects so neither libibus-1.0-dev
    // nor libglib2.0-dev headers/symlinks are required (zero sudo / zero -dev deps).
    println!("cargo:rustc-link-arg=-l:libibus-1.0.so.5");
    println!("cargo:rustc-link-arg=-l:libgio-2.0.so.0");
    println!("cargo:rustc-link-arg=-l:libgobject-2.0.so.0");
    println!("cargo:rustc-link-arg=-l:libglib-2.0.so.0");
    println!("cargo:rerun-if-changed=build.rs");
}
