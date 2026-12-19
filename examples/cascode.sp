* NetlistDraw example - cascode current mirror (4 MOS)
.subckt cascode_mirror d1 d2
VDD  vdd 0 1.8
IREF vdd d1 20u
M1   d1 d1 0   nch w=4u l=0.5u
M2   d2 d1 0   nch w=4u l=0.5u
M3   d2 d3 vdd pch w=8u l=0.5u
M4   d3 d3 vdd pch w=8u l=0.5u
RLOAD d2 0 20k
.ends cascode_mirror
