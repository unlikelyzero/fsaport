// The GameCube's write-gather pipe (GXWGFifo, 0xCC008000) as Aurora's command
// FIFO: every store the game makes appends the value big-endian, and Aurora's
// command processor decodes the stream as the GPU did.
//
// Built against Aurora's headers only (not the decomp's SDK headers); the game
// side is declared in game/libs/sdk/include/dolphin/gx/GXVert.h.
#include "gx/fifo.hpp"

using namespace aurora::gx;

extern "C" {
volatile unsigned char fsa_gx_pipe[16];
}
// Little-endian host: the value's bytes are the low ones of `big`.
void fsa_gxpipe_slow(unsigned int big, unsigned int bytes) { fifo::write_data(&big, bytes); }
