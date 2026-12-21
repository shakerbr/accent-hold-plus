UUID = accent-hold-plus@shakerbr
BUNDLE = $(UUID).shell-extension.zip

JS_FILES = extension.js pressHold.js holdMachine.js accentPicker.js popupView.js \
           popupStyle.js chipContent.js imPatch.js pasteInsert.js placement.js \
           panelIndicator.js dbusBridge.js ibusRedirect.js characterSets.js \
           unicodeNames.js prefs.js demo.js demoScript.js

.PHONY: all check test schemas pack install uninstall clean

all: install

check:
	@for f in $(JS_FILES); do node --check "$$f" || exit 1; done
	glib-compile-schemas --strict --dry-run schemas/
	@echo "Syntax and schema checks passed."

test:
	gjs -m tests/run.js
	python3 ibus/test_holdcore.py

schemas:
	glib-compile-schemas schemas/

pack: schemas
	gnome-extensions pack . --force \
		--extra-source=pressHold.js \
		--extra-source=holdMachine.js \
		--extra-source=accentPicker.js \
		--extra-source=popupView.js \
		--extra-source=popupStyle.js \
		--extra-source=chipContent.js \
		--extra-source=imPatch.js \
		--extra-source=pasteInsert.js \
		--extra-source=placement.js \
		--extra-source=panelIndicator.js \
		--extra-source=dbusBridge.js \
		--extra-source=ibusRedirect.js \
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
