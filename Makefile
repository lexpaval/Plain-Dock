.PHONY: pack install release test test-versions gallery clean

UUID := plain-dock@lexpaval.com
VERSION ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo "dev")
# The store numbers each upload itself; version-name is the one it shows. Only
# a clean checkout of a tag gets one: v1.2.0 shows as 1.2.0.
TAG := $(shell git describe --tags --exact-match 2>/dev/null)
VERSION_NAME := $(if $(and $(TAG),$(filter-out %-dirty,$(VERSION))),$(patsubst v%,%,$(TAG)))
ZIP := dist/$(UUID).shell-extension.zip

# The store's package: only the files the extension runs
pack:
	rm -rf dist/build && mkdir -p dist/build/schemas
	cp extension.js prefs.js stylesheet.css dist/build/
	cp schemas/*.gschema.xml dist/build/schemas/
	jq '$(if $(VERSION_NAME),. + {"version-name": "$(VERSION_NAME)"},.)' metadata.json > dist/build/metadata.json
	gnome-extensions pack --force -o dist dist/build
	rm -rf dist/build
	@echo "$(ZIP) ($(or $(VERSION_NAME),no version-name: not a clean tag))"

# Takes effect at the next login, or in a nested shell (README: Try it)
install: pack
	gnome-extensions install --force $(ZIP)

# The package to upload, from a clean tag only
release:
	@test -n "$(VERSION_NAME)" || { echo "Not a clean tag ($(VERSION)): tag the release first, e.g. git tag v1.0.0"; exit 1; }
	@test -f release-notes/$(TAG).md || { echo "release-notes/$(TAG).md is missing"; exit 1; }
	$(MAKE) pack

test:
	test/run.sh

test-versions:
	test/versions.sh

gallery:
	test/gallery.sh

clean:
	rm -rf dist
