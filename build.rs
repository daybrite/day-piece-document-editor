// Copyright © The Daybrite Project
// SPDX-License-Identifier: MPL-2.0
use std::{env, path::PathBuf};

fn main() {
    day_build::generate_locales().expect("editor catalogs");
    // Piece assets are staged under the package name. Generate their typed
    // handles independently of the consuming app's resource root and flavor.
    let mut plan = day_build::plan_resources(&PathBuf::from(env!("CARGO_MANIFEST_DIR")))
        .expect("editor resources");
    plan.strings.clear();
    plan.locales.clear();
    println!("cargo:rerun-if-changed=resource/assets");
    let dest = PathBuf::from(env::var_os("OUT_DIR").expect("Cargo output directory"));
    std::fs::write(dest.join("day_resources.rs"), day_build::render(&plan))
        .expect("editor asset constants");
}
