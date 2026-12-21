package io.netty.buffer;

import java.util.Arrays;

/** A plain byte buffer with the methods of Netty's the probe calls, for tests. */
public class ByteBuf {
    private final byte[] bytes;
    private int reader;

    public ByteBuf(byte[] bytes) {
        this.bytes = bytes;
    }

    public int readableBytes() {
        return bytes.length - reader;
    }

    public int readerIndex() {
        return reader;
    }

    public ByteBuf getBytes(int index, byte[] dst, int dstIndex, int length) {
        System.arraycopy(bytes, index, dst, dstIndex, length);
        return this;
    }

    public ByteBuf skipBytes(int length) {
        reader += length;
        return this;
    }

    public byte[] rest() {
        return Arrays.copyOfRange(bytes, reader, bytes.length);
    }
}
