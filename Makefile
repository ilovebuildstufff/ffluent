test:
	@npm test

JSDOC = node_modules/.bin/jsdoc
JSDOC_CONF = tools/jsdoc-conf.json

doc:
	$(JSDOC) --configure $(JSDOC_CONF)

.PHONY: test doc