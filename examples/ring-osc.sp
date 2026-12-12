* NetlistDraw example — 3-stage CMOS ring oscillator
VDD vdd 0 1.8
* stage 1
MP1 n1 n3 vdd vdd pch w=4u l=0.18u
MN1 n1 n3 0   0   nch w=2u l=0.18u
* stage 2
MP2 n2 n1 vdd vdd pch w=4u l=0.18u
MN2 n2 n1 0   0   nch w=2u l=0.18u
* stage 3
MP3 n3 n2 vdd vdd pch w=4u l=0.18u
MN3 n3 n2 0   0   nch w=2u l=0.18u
