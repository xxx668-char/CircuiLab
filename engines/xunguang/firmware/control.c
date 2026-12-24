#include "control.h"
#include "settings.h"

static int limit(int u) {
    return u < -1000 ? -1000 : (u > 1000 ? 1000 : u);
}

// Fixed-point control shared verbatim between host tests and target.
// Positive error means black to the left, so command the right wheel faster.
void xg_step(Follower *s, unsigned mask) {
    int count = 0, sum = 0;
    for (unsigned i = 0; i < 5; i++) {
        if (mask & (1u << i)) {
            sum += 20 - (int)i * 10; // mm from array centre
            count++;
        }
    }
    if (!count) {
        // Start halted. A short dropout while running ramps to zero, not blind search.
        if (s->missed < 10) s->missed++;
        int n = 10 - (int)s->missed;
        s->left = s->left * n / (n + 1);
        s->right = s->right * n / (n + 1);
        if (!n) s->prior = 0;
        return;
    }

    int error = sum / count;
    int turn = (error * XG_STEER + (error - s->prior) * 10) / 10;
    s->prior = error;
    s->missed = 0;
    s->left = limit(XG_CRUISE - turn);
    s->right = limit(XG_CRUISE + turn);
}

#if defined(XG_DESKTOP)
__declspec(dllexport) void tick(Follower *state, unsigned mask) {
    xg_step(state, mask);
}
#endif
