ENTRY(start)
MEMORY {
  FLASH (rx) : ORIGIN = 0x08000000, LENGTH = 1024K
  RAM (rwx)  : ORIGIN = 0x20000000, LENGTH = 128K
}
_stack = ORIGIN(RAM) + LENGTH(RAM);
SECTIONS {
  .vectors : { KEEP(*(.vectors)) } >FLASH
  .text : { *(.text*) *(.rodata*) } >FLASH
  .data : { *(.data*) } >RAM AT>FLASH
  ASSERT(SIZEOF(.data) == 0, "Add .data initialization to startup before using writable initializers")
  .bss (NOLOAD) : { . = ALIGN(4); _zbss = .; *(.bss*) *(COMMON) . = ALIGN(4); _ebss = .; } >RAM
  ASSERT(_ebss <= _stack - 4096, "Stack reserve violated")
  /DISCARD/ : { *(.ARM.exidx*) *(.ARM.extab*) }
}
