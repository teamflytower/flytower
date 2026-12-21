package dev.flytower.probe;

/** Just enough JSON writing for the probe's messages. */
final class Json {
    private final StringBuilder out = new StringBuilder();
    private boolean first = true;

    Json open() {
        comma();
        out.append('{');
        first = true;
        return this;
    }

    Json close() {
        out.append('}');
        first = false;
        return this;
    }

    Json openArray() {
        comma();
        out.append('[');
        first = true;
        return this;
    }

    Json closeArray() {
        out.append(']');
        first = false;
        return this;
    }

    Json key(String k) {
        comma();
        string(k);
        out.append(':');
        first = true;
        return this;
    }

    Json value(String v) {
        comma();
        string(v);
        return this;
    }

    Json value(double v) {
        comma();
        if (Double.isFinite(v)) {
            if (v == Math.rint(v) && Math.abs(v) < 1e15) out.append((long) v);
            else out.append(v);
        } else {
            out.append('0');
        }
        return this;
    }

    Json field(String k, String v) {
        return key(k).value(v);
    }

    Json field(String k, double v) {
        return key(k).value(v);
    }

    private void comma() {
        if (!first) out.append(',');
        first = false;
    }

    private void string(String s) {
        out.append('"');
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '"' -> out.append("\\\"");
                case '\\' -> out.append("\\\\");
                case '\n' -> out.append("\\n");
                case '\r' -> out.append("\\r");
                case '\t' -> out.append("\\t");
                default -> {
                    if (c < 0x20) out.append(String.format("\\u%04x", (int) c));
                    else out.append(c);
                }
            }
        }
        out.append('"');
    }

    @Override
    public String toString() {
        return out.toString();
    }
}
