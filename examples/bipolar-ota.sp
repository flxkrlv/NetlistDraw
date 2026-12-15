* Differential amplifier with mirror load and mirrored tail current
.model npn NPN
.model pnp PNP
.subckt ota plus minus out VCC VEE
Q1 ref plus tail npn
Q2 out minus tail npn
Q3 ref ref VCC pnp
Q4 out ref VCC pnp
Q5 tail bias VEE npn
Q6 bias bias VEE npn
I1 VCC bias 20u
CL out VEE 1p
.ends
