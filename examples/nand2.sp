* NetlistDraw example - CMOS 2-input NAND
.subckt nand2 a b y
VDD vdd 0 1.8
VA  a 0 0
VB  b 0 0
MP1 y a vdd vdd pch w=4u l=0.18u
MP2 y b vdd vdd pch w=4u l=0.18u
MN1 y a n1  0   nch w=2u l=0.18u
MN2 n1 b 0   0   nch w=2u l=0.18u
.ends nand2
