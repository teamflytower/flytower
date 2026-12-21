package net.minecraft.server;

import java.util.function.BooleanSupplier;

/** Stands in for the game's class in tests: the same name and tick method. */
public class MinecraftServer {
    public int ticks;

    protected void tickServer(BooleanSupplier haveTime) {
        if (haveTime.getAsBoolean()) {
            ticks++;
        } else {
            ticks += 2;
        }
    }

    public void run(BooleanSupplier haveTime) {
        tickServer(haveTime);
    }
}
