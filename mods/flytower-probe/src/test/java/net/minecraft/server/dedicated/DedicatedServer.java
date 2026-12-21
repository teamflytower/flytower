package net.minecraft.server.dedicated;

import java.util.function.BooleanSupplier;
import net.minecraft.server.MinecraftServer;

/** Like the game's, it overrides the tick and calls up to MinecraftServer's. */
public class DedicatedServer extends MinecraftServer {
    public int extra;

    @Override
    protected void tickServer(BooleanSupplier haveTime) {
        super.tickServer(haveTime);
        extra++;
    }
}
