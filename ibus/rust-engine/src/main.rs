use accent_hold_plus_ibus::engine;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.iter().skip(1).any(|a| a == "--component") {
        print!("{}", engine::component_xml());
        return;
    }
    if !args.iter().skip(1).any(|a| a == "--ibus") {
        eprintln!("Usage: accent-hold-plus-ibus --ibus | --component");
        std::process::exit(2);
    }
    engine::run_ibus_main();
}
