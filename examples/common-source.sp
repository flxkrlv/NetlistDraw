* NetlistDraw example - common-source stage with load resistor and capacitor
.subckt common_source in out
VDD vdd 0 1.8
VIN in 0 0.7
M1  out in 0 nch w=10u l=0.5u
RD  vdd out 2k
CL  out 0 1p
.ends common_source
