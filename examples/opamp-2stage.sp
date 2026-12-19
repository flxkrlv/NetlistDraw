* NetlistDraw example - two-stage Miller operational amplifier
.subckt opamp_2stage inp inn out nbias nbias2
VDD  vdd 0 1.8
VSS  vss 0 -1.8
VINP inp 0 0
VINN inn 0 0
* input differential pair
M1   n1 inp tail nch w=8u l=0.5u
M2   n2 inn tail nch w=8u l=0.5u
M3   tail nbias vss nch w=16u l=1u
* PMOS current-mirror load
M4   n1 n1 vdd pch w=16u l=0.5u
M5   n2 n1 vdd pch w=16u l=0.5u
* second stage
M6   out n2 vss nch w=32u l=0.5u
M7   out nbias2 vdd pch w=48u l=0.5u
* Miller compensation
CC   n2 out 2p
RZ   out nz 200
CZ   nz n2 1p
.ends opamp_2stage
