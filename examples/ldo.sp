* NetlistDraw example - low-dropout regulator
* PMOS pass device, error amplifier and feedback divider.
.subckt ldo vin vref vout nbias
VIN  vin 0 3.3
VREF vref 0 1.2
* error amplifier (simple differential stage)
M1   n1 vref tail nch w=8u l=1u
M2   fb n2 tail nch w=8u l=1u
M3   tail nbias 0 nch w=16u l=1u
M4   n1 n1 vin pch w=16u l=1u
M5   n2 n1 vin pch w=16u l=1u
* pass device and output
MP   vout n2 vin pch w=200u l=0.5u
R1   vout fb 100k
R2   fb 0 50k
COUT vout 0 1u
.ends ldo
