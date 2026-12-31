UUID = accent-hold-plus@shakerbr
BUNDLE = $(UUID).shell-extension.zip
RUST_MANIFEST = ibus/rust-engine/Cargo.toml
CARGO ?= cargo
CARGO_FLAGS ?=

JS_FILES = extension.js pressHold.js holdMachine.js accentPicker.js popupView.js \
           popupUtils.js pasteInsert.js dbusBridge.js characterSets.js \
           unicodeNames.js prefs.js demo.js demoScript.js

.PHONY: all check test rust build-rust schemas pack install uninstall clean

all: install

check:
	@for f in $(JS_FILES); do node --check "$$f" || exit 1; done
	glib-compile-schemas --strict --dry-run schemas/
	python3 -m py_compile ibus/engine.py ibus/holdcore.py ibus/test_holdcore.py
	@if command -v $(CARGO) >/dev/null 2>&1; then \
		$(CARGO) check $(CARGO_FLAGS) --manifest-path $(RUST_MANIFEST); \
	else \
		echo "cargo not found; skipping Rust check"; \
	fi
	@echo "Syntax, schema, Python and Rust checks passed."

test:
	gjs -m tests/run.js
	python3 ibus/test_holdcore.py
	@if command -v $(CARGO) >/dev/null 2>&1; then \
		$(CARGO) test $(CARGO_FLAGS) --manifest-path $(RUST_MANIFEST); \
	else \
		echo "cargo not found; skipping Rust tests"; \
	fi

rust: build-rust

build-rust:
	$(CARGO) build --release $(CARGO_FLAGS) --manifest-path $(RUST_MANIFEST)

schemas:
	glib-compile-schemas schemas/

pack: schemas
	gnome-extensions pack . --force \
		--extra-source=pressHold.js \
		--extra-source=holdMachine.js \
		--extra-source=accentPicker.js \
		--extra-source=popupView.js \
		--extra-source=popupUtils.js \
		--extra-source=pasteInsert.js \
		--extra-source=dbusBridge.js \
		--extra-source=characterSets.js \
		--extra-source=unicodeNames.js \
		--extra-source=demo.js \
		--extra-source=demoScript.js \
		--extra-source=stylesheet.css \
		--extra-source=icons \
		--extra-source=THIRD_PARTY_NOTICES.md \
		-o .

install: pack
	gnome-extensions install --force $(BUNDLE)
	@echo "Installed $(UUID). On Wayland, log out/in (if newly installed) then run: gnome-extensions enable $(UUID)"

uninstall:
	gnome-extensions uninstall $(UUID)

clean:
	rm -f $(BUNDLE) schemas/gschemas.compiled
	rm -rf ibus/rust-engine/target ibus/__pycache__ scripts/__pycache__
