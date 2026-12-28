// Formatter function for VCU/eFuses/... topics.
const _FORMAT_EFUSE_TOPICS = (eFuse: string) =>
  ({
    ADC: `VCU/eFuses/${eFuse}/ADC`,
    Voltage: `VCU/eFuses/${eFuse}/Voltage`,
    Current: `VCU/eFuses/${eFuse}/Current`,
    Faulted: `VCU/eFuses/${eFuse}/Faulted`,
    Enabled: `VCU/eFuses/${eFuse}/Enabled`,
    Control_State: `VCU/eFuses/${eFuse}/Control_State`
  }) as const;

export const EFUSE_TOPICS = {
  // VCU Topics (i.e., data being sent out by VCU).
  VCU: {
    // Echo Messages
    Echo: {
      Motor_Temp: 'VCU/Echo/Motor_Temp',
      Controller_Temp: 'VCU/Echo/Controller_Temp',
      Battbox_Temp: 'VCU/Echo/Battbox_Temp',
      Brake_State: 'VCU/Echo/Brake_State',
      BMS_Shutdown: 'VCU/Echo/BMS_Shutdown_From_VCU'
    },

    // RTDS Messages
    RTDS: {
      Pin_State: 'VCU/RTDS/Pin_State',
      Sounding_State: 'VCU/RTDS/Sounding_State',
      Reverse_State: 'VCU/RTDS/Reverse_State',
      Error_State: 'VCU/RTDS/Error_State'
    },

    // eFuse Data Messages
    eFuses: {
      Dashboard: _FORMAT_EFUSE_TOPICS('Dashboard'),
      Brake: _FORMAT_EFUSE_TOPICS('Brake'),
      Shutdown: _FORMAT_EFUSE_TOPICS('Shutdown'),
      LV: _FORMAT_EFUSE_TOPICS('LV'),
      Radfan: _FORMAT_EFUSE_TOPICS('Radfan'),
      Fanbatt: _FORMAT_EFUSE_TOPICS('Fanbatt'),
      PumpOne: _FORMAT_EFUSE_TOPICS('PumpOne'),
      PumpTwo: _FORMAT_EFUSE_TOPICS('PumpTwo'),
      Spare: _FORMAT_EFUSE_TOPICS('Spare'),
      Battbox: _FORMAT_EFUSE_TOPICS('Battbox'),
      MC: _FORMAT_EFUSE_TOPICS('MC')
    },

    // Low-voltage battery — the physical LV battery pack.
    // Distinct from the LV eFuse (VCU/eFuses/LV/...) above.
    LV: {
      Voltage: 'VCU/LV/voltage',
      LowVoltageFault: 'VCU/Faults/Non-Critical/LV_LOW_VOLTAGE_FAULT'
    }
  },

  // Calypso eFuse state commands (i.e., commands sent to VCU by Calypso), as acknowledged on CMD_STATE.
  Calypso: {
    eFuse_Commands: {
      Dashboard: 'CMD_STATE/eFuse_Dashboard/state',
      Brake: 'CMD_STATE/eFuse_Brake/state',
      Shutdown: 'CMD_STATE/eFuse_Shutdown/state',
      LV: 'CMD_STATE/eFuse_LV/state',
      Radfan: 'CMD_STATE/eFuse_Radfan/state',
      Fanbatt: 'CMD_STATE/eFuse_Fanbatt/state',
      PumpOne: 'CMD_STATE/eFuse_PumpOne/state',
      PumpTwo: 'CMD_STATE/eFuse_PumpTwo/state',
      Spare: 'CMD_STATE/eFuse_Spare/state',
      Battbox: 'CMD_STATE/eFuse_Battbox/state',
      MC: 'CMD_STATE/eFuse_MC/state'
    }
  }
} as const;
