* NetlistDraw example - NMOS current mirror
* A diode-connected reference device mirrors its current into M2.
.subckt current_mirror d1 out
.param wn=2u ln=0.18u
VDD  vdd 0 1.8
IREF vdd d1 10u
M1   d1 d1 0   nch w={wn} l={ln}
M2   out d1 0  nch w={wn} l={ln}
RLOAD vdd out 10k
.ends current_mirror
