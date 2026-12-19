* CMOS inverter with explicit supply pins and a capacitive load
.subckt inv a y vdd vss
MP y a vdd vdd pch w=4u l=0.18u
MN y a vss vss nch w=2u l=0.18u
.ends inv
.subckt hierarchical_inverter in out
X1 in out VDD 0 inv
CL out 0 10f
.ends hierarchical_inverter
