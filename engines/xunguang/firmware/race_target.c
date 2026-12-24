// Instruction-in-the-loop target, not a loadable production board support package.
// The emulated bus presents a quantized IMU sample and ready bit, not an SPI bus.
#include "race.h"
#define REG(a) (*(volatile uint32_t *)(a))
#define GPIOB 0x40020400u
#define GPIOD 0x40020c00u
#define TIM2  0x40000000u
#define TIM3  0x40000400u
#define TIM4  0x40000800u
#define TEST_PORT 0x2001c000u
static Race state;

static inline __attribute__((always_inline)) void drive(int left, int right) {
    unsigned out = (left ? 1u<<8 : 0u) | (right ? 1u<<10 : 0u);
    REG(GPIOD+0x18) = ((0xf00u ^ out)<<16) | out;
    REG(TIM3+0x3c) = left;
    REG(TIM3+0x40) = right;
}
static void sample(void) {
    unsigned black = ~REG(GPIOD+0x10);
    unsigned mask = (black & 15u) | ((black >> 2) & 16u);
    race_step(&state, mask, REG(TIM2+0x24), REG(TIM4+0x24),
              (int16_t)REG(TEST_PORT),REG(TEST_PORT+4),REG(TEST_PORT+8));
    drive(state.left,state.right);
    // Separate measurement port: the controller cannot read the simulation world.
    REG(TEST_PORT+12) = state.mode;
    REG(TEST_PORT+16) = state.imu_used;
    REG(TEST_PORT+20) = state.target_l;
    REG(TEST_PORT+24) = state.target_r;
    REG(TEST_PORT+28) = state.speed_l;
    REG(TEST_PORT+32) = state.speed_r;
    REG(TEST_PORT+36) = state.encoder_fault;
}
static void trap(void) {
    drive(0,0);
    for (;;) __asm volatile("wfi");
}
static inline __attribute__((always_inline)) void counter(unsigned t){
    REG(t+0x2c)=65535;
    REG(t+0x18)=0x0101;
    REG(t+0x08)=3;
    REG(t+0x20)=0x11;
    REG(t)=1;
}
__attribute__((used,noinline)) static void initialize(void) {
    extern unsigned _zbss, _ebss;
    for (volatile unsigned *p=&_zbss;p<&_ebss;++p) *p=0;
    REG(0xe000ed08u)=0x08000000u;
    REG(0x40023830u)|=10; REG(0x40023840u)|=7;
    counter(TIM2);counter(TIM4);
    REG(GPIOD)=0x00550000u;
    REG(GPIOD+0x0c)=0x1055u;
    REG(GPIOB+0x20)=0x22u; REG(GPIOB)=10;
    REG(TIM3+0x28)=15; REG(TIM3+0x2c)=999;
    REG(TIM3+0x1c)=0x6868u; drive(0,0);
    REG(TIM3+0x20)=0x1100; REG(TIM3+0x14)=1; REG(TIM3)=0x81;
    REG(0xe000e014u)=159999u;REG(0xe000e018u)=0;REG(0xe000e010u)=7;
}
// Restore the reset SP before idling so the virtual IRQ return check is exact.
__attribute__((naked)) void start(void) {
    __asm volatile("bl initialize\n1: wfi\nb 1b");
}
typedef void (*Handler)(void);
extern unsigned _stack;
__attribute__((used, section(".vectors"))) static Handler const vectors[] = {
    (Handler)&_stack, start, trap, trap, trap, trap, trap, 0, 0, 0, 0, trap, trap, 0, trap, sample
};
