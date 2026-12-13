.PHONY: run test assets version

run:
	./bin/gittimemachine

test:
	python3 -m unittest discover -s tests -v

assets:
	python3 tools/make_assets.py

version:
	./bin/gittimemachine --version
