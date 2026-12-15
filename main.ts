// jsonflat entry: flattens /input/<id>.in (a JSON array of objects) into /output/<id>.out, a CSV
// table with dotted column names ($MAKEFUN_INPUT_DIR / $MAKEFUN_OUTPUT_DIR outside a container).
// Kept to one statement: Node strips a .ts file's types before it runs, at a cost that grows
// with the file, so the flattener itself lives in flatten.cjs, which loads as plain JavaScript.
require('./flatten.cjs');
