* NetlistDraw example - CMOS inverter
.subckt cmos_inverter in out
VDD vdd 0 1.8
VIN in 0 0
MP  out in vdd vdd pch w=4u l=0.18u
MN  out in 0   0   nch w=2u l=0.18u
CL  out 0 10f
.ends cmos_inverter
