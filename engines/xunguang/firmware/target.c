#include "control.h"

// STM32F407VG with reset clock tree (HSI=16 MHz). No board SDK or bootloader.
// Pin roles in README.md. No hardware was energized during software validation.
#define REG(addr) (*(volatile uint32_t *)(addr))
#define GPIOB 0x40020400u
#define GPIOD 0x40020c00u
#define TIM3  0x40000400u
#define APB1ENR REG(0x40023840u)
#define AHB1ENR REG(0x40023830u)
#define TICK_CTRL REG(0xe000e010u)
#define TICK_LOAD REG(0xe000e014u)
#define TICK_VAL  REG(0xe000e018u)

static Follower state;

static void drive(int left, int right) {
    unsigned out = left > 0 ? (1u<<8) : (left < 0 ? (1u<<9) : 0u);
    out |= right > 0 ? (1u<<10) : (right < 0 ? (1u<<11) : 0u);
    REG(GPIOD+0x18) = ((0xf00u ^ out)<<16) | out; // BSRR
    REG(TIM3+0x3c) = left < 0 ? -left : left; // CCR3
    REG(TIM3+0x40) = right < 0 ? -right : right; // CCR4
}

static void sample(void) {
    unsigned black = ~REG(GPIOD+0x10); // PD0..3 and PD6, black low
    unsigned mask = (black & 15u) | ((black >> 2) & 16u);
    xg_step(&state, mask);
    drive(state.left, state.right);
}

static void trap(void) {
    drive(0, 0);
    for (;;) __asm volatile("wfi");
}

void start(void) {
    extern unsigned _zbss, _ebss;
    for (volatile unsigned *p = &_zbss; p < &_ebss; ++p) *p = 0;
    REG(0xe000ed08u) = 0x08000000u; // VTOR
    AHB1ENR |= 10u; // B, D
    APB1ENR |= 2u;  // TIM3
    (void)AHB1ENR; (void)APB1ENR;
    REG(GPIOD) = (REG(GPIOD) & ~0x00ff30ffu) | 0x00550000u;
    REG(GPIOD+0x0c) = (REG(GPIOD+0x0c) & ~0x30ffu) | 0x1055u;
    REG(GPIOB+0x20) = (REG(GPIOB+0x20) & ~0xffu) | 0x22u; // AF2
    REG(GPIOB) = (REG(GPIOB) & ~15u) | 10u; // PB0, PB1
    REG(TIM3+0x28) = 15; // PSC
    REG(TIM3+0x2c) = 999; // ARR, 1 kHz
    REG(TIM3+0x1c) = 0x6868u; // PWM mode 1, preload CCR3/4
    drive(0,0);
    REG(TIM3+0x20) = 0x1100u; // enable CH3+4
    REG(TIM3+0x14) = 1; // UG
    REG(TIM3) = 0x81u; // ARPE, CEN
    TICK_LOAD = 159999u;
    TICK_VAL = 0;
    TICK_CTRL = 7;
    for (;;) __asm volatile("wfi");
}

typedef void (*Handler)(void);
extern unsigned _stack;
__attribute__((used, section(".vectors"))) static Handler const vectors[] = {
    (Handler)&_stack, start, trap, trap, trap, trap, trap, 0, 0, 0, 0, trap, trap, 0, trap, sample
};
