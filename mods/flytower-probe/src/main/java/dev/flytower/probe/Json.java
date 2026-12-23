package dev.flytower.probe;

import java.util.LinkedHashMap;
import java.util.Map;

/** Just enough JSON for the probe's messages, and for reading the agent's flat commands. */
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

    /** Writes `text` as it is: only for literals like null. */
    Json raw(String text) {
        comma();
        out.append(text);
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

    /**
     * Reads a flat object of strings and whole numbers, like {"type":"profile","seconds":60},
     * which is all the agent sends. Numbers come back as their text. Null if it isn't one.
     */
    static Map<String, String> flat(String text) {
        Map<String, String> out = new LinkedHashMap<>();
        int[] at = {skip(text, 0)};
        if (!take(text, at, '{')) return null;
        if (take(text, at, '}')) return at[0] == text.length() ? out : null;
        do {
            String key = readString(text, at);
            if (key == null || !take(text, at, ':')) return null;
            String value;
            if (at[0] < text.length() && text.charAt(at[0]) == '"') {
                value = readString(text, at);
            } else {
                int start = at[0];
                while (at[0] < text.length() && (Character.isDigit(text.charAt(at[0])) || text.charAt(at[0]) == '-')) at[0]++;
                value = at[0] > start ? text.substring(start, at[0]) : null;
                at[0] = skip(text, at[0]);
            }
            if (value == null) return null;
            out.put(key, value);
        } while (take(text, at, ','));
        return take(text, at, '}') && at[0] == text.length() ? out : null;
    }

    private static int skip(String s, int i) {
        while (i < s.length() && Character.isWhitespace(s.charAt(i))) i++;
        return i;
    }

    private static boolean take(String s, int[] at, char c) {
        if (at[0] < s.length() && s.charAt(at[0]) == c) {
            at[0] = skip(s, at[0] + 1);
            return true;
        }
        return false;
    }

    /** A string with no escapes beyond \" and \\: the agent sends nothing fancier. */
    private static String readString(String s, int[] at) {
        if (at[0] >= s.length() || s.charAt(at[0]) != '"') return null;
        StringBuilder b = new StringBuilder();
        for (int i = at[0] + 1; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '"') {
                at[0] = skip(s, i + 1);
                return b.toString();
            }
            if (c == '\\') {
                if (++i >= s.length()) return null;
                char e = s.charAt(i);
                if (e != '"' && e != '\\') return null;
                b.append(e);
            } else if (c < 0x20) {
                return null;
            } else {
                b.append(c);
            }
        }
        return null;
    }

    @Override
    public String toString() {
        return out.toString();
    }
}
