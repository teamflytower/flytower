package net.minecraft.server.level;

import java.util.function.BooleanSupplier;

/** Stands in for the game's world class in tests. */
public class ServerLevel {
    public int ticks;

    public void tick(BooleanSupplier haveTime) {
        ticks++;
    }

    public Object dimension() {
        return "ResourceKey[minecraft:dimension / minecraft:the_nether]";
    }
}
