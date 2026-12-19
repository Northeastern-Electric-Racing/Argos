# Client topics

Topics the angular-client binds to (`angular-client/src/utils/topic.utils.ts`), with unit and description from [Odyssey-Definitions](https://github.com/Northeastern-Electric-Racing/Odyssey-Definitions) `can-messages/*.json`. `{chip}` is `Alpha` or `Beta`.

| Topic | Unit | Description |
| --- | --- | --- |
| `BMS/PerCell/{chip}/{segment}/Therms/{cell}` | C | Therm temperature |
| `BMS/PerCell/{chip}/{segment}/Volts/{cell}` | V | Cell voltage |
| `BMS/PerCell/{chip}/{segment}/S_Volts/{cell}` | V | S ADC cell voltage |
| `BMS/PerCell/{chip}/{segment}/Burning/{cell}` | - | Whether cell is burning |
| `BMS/PerCell/{chip}/{segment}/CvS/{cell}` | - | Whether C and S ADCs read too different |
| `BMS/PerCell/{chip}/{segment}/OW/{cell}` | - | Whether an open wire is detected on the cell |
| `BMS/PerCell/{chip}/{segment}/Vref2` | V | 3V reference voltage of ADBMS |
| `BMS/PerCell/{chip}/{segment}/Vres` | V | Vref2 of ADBMS across resistor |
| `BMS/PerCell/{chip}/{segment}/Vanalog` | V | Vreg voltage of ADBMS |
| `BMS/PerCell/{chip}/{segment}/Vdigital` | V | Digital in voltage of ADBMS |
| `BMS/PerCell/{chip}/{segment}/DieTemp` | C | Temperatue of ADBMS die |
| `BMS/Cells/Volts_High_Cell` | - | The highest voltage cell # |
| `BMS/Cells/Volts_High_Chip` | - | The highest voltage cell chip # |
| `BMS/Cells/Volts_High_Value` | V | The highest voltage cell value |
| `BMS/Cells/Volts_Low_Cell` | - | The lowest voltage cell # |
| `BMS/Cells/Volts_Low_Chip` | - | The lowest voltage cell chip # |
| `BMS/Cells/Volts_Low_Value` | V | The lowest voltage cell value |
| `BMS/Cells/Volts_Avg_Value` | V | The average voltage of all cells |
| `BMS/Cells/Temp_High_Cell` | - | The highest temperature cell # |
| `BMS/Cells/Temp_High_Chip` | - | The highest temperature cell chip # |
| `BMS/Cells/Temp_High_Value` | C | The highest temperature cell value |
| `BMS/Cells/Temp_Low_Cell` | - | The lowest temperature cell # |
| `BMS/Cells/Temp_Low_Chip` | - | The lowest temperature cell chip # |
| `BMS/Cells/Temp_Low_Value` | C | The lowest temperature cell value |
| `BMS/Cells/Temp_Avg_Value` | C | The average temperature of all cells |
| `BMS/Commands/Max_DC_Brake_Current_Target` | A | This value determines the maximum allowable brake current on the DC side |
| `BMS/Commands/Max_DC_Current_Target` | A | This value determines the maximum allowable drive current on the DC side |
| `VCU/CarState/speed` | mph | Speed of the car, in miles per hour. |
| `VCU/eFuses/MC/Current` | A | MC eFuse Current. |
| `VCU/eFuses/Fanbatt/Current` | A | Fanbatt eFuse Current. |
| `VCU/eFuses/PumpOne/Current` | A | PumpOne eFuse Current. |
| `VCU/eFuses/LV/Current` | A | LV eFuse Current. |
| `DTI/Temps/Motor_Temperature` | C | Temperature of the motor measured by the inverter |
| `TPU/OnBoard/CpuUsage` | percent | The current total CPU usage (x cores) |
| `TPU/OnBoard/CpuTemp` | celsius | The bus CPU temp of the TPU |
| `TPU/OnBoard/MemAvailable` | MB | The current total memory available for use |
| `TPU/HaLow/RSSI` | int | The signal strength of HaLow |
| `TPU/HaLow/ApMCS` | int | The MCS of the AP station |
| `BMS/Status/Temp_Average` | C | Average of all thermistor readings |
| `BMS/Pack/SoC` | % | Pack state of charge |
| `BMS/Charging/Current` | A | Current to charge at |
| `BMS/Status/State` | - | The system state |
| `BMS/Charging/Control` | - | Whether to charge |
| `Charger/Box/F_CommTimeout` | bool | Communications timeout occured |
| `Charger/Box/F_HardwareFailure` | bool | Charger hardware failure |
| `Charger/Box/F_OverTemp` | bool | Carger overtemperature |
| `Charger/Box/F_VoltageWrong` | bool | Detected voltage out of range |
| `Charger/Box/F_WrongBatConnection` | bool | Battery polarity incorrect/open |
| `BMS/Faults/Critical/CCL_Enforce` | - | CCL is not being obeyed |
| `BMS/Faults/Critical/DCL_Enforce` | - | DCL not being obeyed |
| `BMS/Faults/Critical/Cell_Voltage_Low` | - | Cell voltage is low |
| `BMS/Faults/Critical/Cell_Voltage_High` | - | Cell voltage is high |
| `BMS/Faults/Critical/Charging_Voltage_High` | - | Voltage when charging is high |
| `BMS/Faults/Critical/Pack_too_hot` | - | Pack is too hot |
| `BMS/Faults/Critical/High_die_temp` | - | Die temp ts too high |
| `BMS/Faults/Critical/Cell_open_wire` | - | Open wire detected on one or more cells |
| `BMS/PerCell/OverflowID` | can_id | The CAN ID that overflowed |
| `VCU/Pedals/Voltages/brake_1` | V | Voltage reading from Brake Pedal Sensor 1 |
| `VCU/Pedals/Voltages/brake_2` | V | Voltage reading from Brake Pedal Sensor 2 |

## Not in Odyssey-Definitions

Synthetic, client-side or placeholder topics with no CAN definition: `Argos/Message_Rate`, `Driver`, `Location`, `Viewers`, `Latency`, `Old_Latency`, `BMS/PerChip/PECErrorChip`, `BMS/Segment_Temp/{segment}`, `BMS/Segment_Volt/{segment}`, `BMS/Segment_Total_Volt/{segment}`, `BMS/PerCell/{chip}/{segment}/SegTemp`, `BMS/PerCell/{chip}/{segment}/Faults/{fault}`, `TPU/GPS/Location`, `BMS/Status/Balancing`, `BMS/Pack/Voltage`, `Motor Usage`, `Cooling Usage`, `Steering Angle`, `Torque`, `Acceleration`, `XYZAcceleration`.
