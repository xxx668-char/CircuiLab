#pragma once
#include <stdint.h>

typedef struct {
    int prior;
    int left, right; // Signed PWM per mille
    unsigned missed;
} Follower;

// One call per 10 ms, bit 0 is the leftmost probe, black = 1.
void xg_step(Follower *state, unsigned mask);
