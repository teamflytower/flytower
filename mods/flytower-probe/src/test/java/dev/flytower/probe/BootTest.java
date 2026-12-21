package dev.flytower.probe;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.lang.reflect.Method;
import org.junit.jupiter.api.Test;

class BootTest {
    @Test
    void readsJavaVersions() throws Exception {
        Method feature = Class.forName("dev.flytower.probe.boot.Boot").getDeclaredMethod("feature", String.class);
        feature.setAccessible(true);
        assertEquals(8, feature.invoke(null, "1.8"));
        assertEquals(25, feature.invoke(null, "25"));
        assertEquals(21, feature.invoke(null, "21.0"));
        assertEquals(0, feature.invoke(null, "x"));
    }
}
