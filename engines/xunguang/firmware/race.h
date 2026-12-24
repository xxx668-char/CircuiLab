#ifndef XG_RACE_H
#define XG_RACE_H
#include <stdint.h>

// Trained only in simulation. Do not deploy without a board-specific HAL.
enum { TRACK, INTERSECTION, BRIDGE, SAFE_HALT };
typedef struct {
    int32_t left, right, mode, error, lost, last_l, last_r, speed_l, speed_r,
        i_l, i_r, target_l, target_r, imu_used, encoder_fault, stale_l, stale_r,
        target, gyro_age, gyro_last;
} Race;

#if defined(XG_DESKTOP)
__declspec(dllexport)
#endif
void race_step(Race *s, unsigned mask, unsigned cnt_l, unsigned cnt_r,
               int gyro_mrad, unsigned ready, unsigned policy);
#endif
