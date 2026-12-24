#include "race.h"
#include "race_config.h"

static int clip(int v, int a, int b) { return v < a ? a : v > b ? b : v; }
static int magnitude(int v) { return v < 0 ? -v : v; }

// Duty in thousandths. Forward only. Integrator stops during saturation.
static int drive(int target, int measured, int *acc, unsigned policy) {
    int feed = 50 + target * 950 / FREE_SPEED;
    if (!policy) return clip(feed,0,1000);
    int e = target - measured;
    int v = feed + e/3 + *acc/50;
    if ((v < 1000 || e < 0) && (v > 0 || e > 0))
        *acc = clip(*acc + e,-9000,9000);
    return clip(v,0,1000);
}

static void measure(unsigned raw, int *prev, int *speed, int *stale, int target) {
    int delta = (int16_t)(raw - (unsigned)*prev);
    *prev = (int)(raw & 65535u);
    *stale = delta == 0 && target > 60 ? *stale + 1 : 0;
    // 10 ms period. CIRC_UM is wheel circumference in micrometres.
    int instant = clip(delta, -100, 100) * CIRC_UM / (10 * COUNTS_PER_TURN);
    *speed = (2 * *speed + instant)/3;
    if (magnitude(delta) > 100) *stale = 100;
}

// policy 0 = feed-forward, 1 adds wheel PI, 2 adds scheduling, 3 adds yaw damping.
#if defined(XG_DESKTOP)
__declspec(dllexport)
#endif
void race_step(Race *s, unsigned mask, unsigned cnt_l, unsigned cnt_r,
               int gyro_mrad, unsigned ready, unsigned policy) {
    measure(cnt_l,&s->last_l,&s->speed_l,&s->stale_l,s->target_l);
    measure(cnt_r,&s->last_r,&s->speed_r,&s->stale_r,s->target_r);
    if (s->stale_l >= 20 || s->stale_r >= 20) s->encoder_fault = 1;
    s->gyro_age = (gyro_mrad==s->gyro_last) ? clip(s->gyro_age+1,0,100) : 0;
    s->gyro_last = gyro_mrad;
    s->imu_used = policy >= 3 && ready && magnitude(gyro_mrad)<5000 && s->gyro_age < 20;
    int sum=0, n=0;
    for (unsigned i=0;i<5;i++) {
        if (mask & (1u << i)) { sum+=20-(int)i*10; n++; }
    }
    s->lost = n ? 0 : clip(s->lost+1,0,50);
    if (s->mode==SAFE_HALT || s->encoder_fault || s->lost > 15 || (!n && !s->target)) {
        s->left=s->right=s->target_l=s->target_r=s->i_l=s->i_r=0;
        s->mode=SAFE_HALT;
        return;
    }
    s->mode = !n ? BRIDGE : n>=4 ? INTERSECTION : TRACK;
    int err = s->mode==TRACK ? sum/n : 0;
    int omega = err*YAW_GAIN + (err - s->error)*24;
    s->error = err;
    if (s->imu_used) omega += (omega - gyro_mrad)/10;
    int set = SPEED;
    if (policy>=2) set = clip(SPEED*115/100 - magnitude(err)*5, SPEED*2/3, 340);
    if (s->mode==BRIDGE) set = SPEED*4/5;
    if (s->mode==INTERSECTION) set = SPEED;
    s->target += clip(set-s->target,-12,10);
    int turn = clip(omega*TRACK_UM/2000000, -s->target, s->target);
    s->target_l = clip(s->target-turn,0,FREE_SPEED);
    s->target_r = clip(s->target+turn,0,FREE_SPEED);
    s->left = drive(s->target_l,s->speed_l,&s->i_l,policy);
    s->right = drive(s->target_r,s->speed_r,&s->i_r,policy);
}
