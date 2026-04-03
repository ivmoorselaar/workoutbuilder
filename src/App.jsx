import { useState, useCallback } from "react";

// ─── FIT FILE GENERATION ────────────────────────────────────────────────────

function writeFitFile(workoutName, steps) {
  // FIT protocol constants
  const WORKOUT_MESG_NUM = 26;
  const WORKOUT_STEP_MESG_NUM = 27;
  const FILE_ID_MESG_NUM = 0;

  const records = [];

  // Helper: write little-endian integers
  function u8(v) { return [v & 0xff]; }
  function u16(v) { return [v & 0xff, (v >> 8) & 0xff]; }
  function u32(v) { return [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >> 24) & 0xff]; }

  // CRC table
  const CRC_TABLE = [];
  for (let i = 0; i < 16; i++) {
    let tmp = i;
    if (tmp & 4) tmp = (tmp >> 1) ^ 0x000C;
    else tmp >>= 1;
    if (tmp & 2) tmp = (tmp >> 1) ^ 0x000C;
    else tmp >>= 1;
    if (tmp & 1) tmp = (tmp >> 1) ^ 0x000C;
    else tmp >>= 1;
    CRC_TABLE.push(tmp);
  }

  function computeCRC(data) {
    let crc = 0;
    for (let i = 0; i < data.length; i++) {
      let tmp = CRC_TABLE[crc & 0xf];
      crc = (crc >> 4) & 0x0fff;
      crc ^= (tmp << 8) | ((data[i] & 0xf) << 4);
      tmp = CRC_TABLE[crc & 0xf];
      crc = (crc >> 4) & 0x0fff;
      crc ^= (tmp << 8) | (data[i] & 0xf0);
    }
    return crc;
  }

  // Definition message builder
  function defMsg(localNum, globalNum, fields) {
    const fieldDefs = fields.flatMap(([num, size, baseType]) => [num, size, baseType]);
    const content = [
      0x00, // reserved
      0x00, // architecture: little-endian
      ...u16(globalNum),
      fields.length,
      ...fieldDefs,
    ];
    const header = 0x40 | (localNum & 0x0f);
    return [header, ...content];
  }

  // Data message builder
  function dataMsg(localNum, values) {
    return [localNum & 0x0f, ...values.flat()];
  }

  // ── FILE ID (local 0) ──
  records.push(defMsg(0, FILE_ID_MESG_NUM, [
    [0, 1, 0], // type: enum
    [1, 2, 132], // manufacturer: uint16
    [2, 2, 132], // product: uint16
    [4, 4, 134], // time_created: uint32
    [3, 4, 134], // serial_number: uint32z
  ]));
  const now = Math.floor(Date.now() / 1000) - 631065600; // Garmin epoch
  records.push(dataMsg(0, [
    u8(5),       // type = workout
    u16(1),      // manufacturer = Garmin
    u16(3112),   // product = Forerunner 255
    u32(now),
    u32(12345678),
  ]));

  // ── WORKOUT (local 1) ──
  const nameBytes = [];
  for (let i = 0; i < 16; i++) {
    nameBytes.push(i < workoutName.length ? workoutName.charCodeAt(i) : 0);
  }
  records.push(defMsg(1, WORKOUT_MESG_NUM, [
    [4, 4, 134],  // num_valid_steps: uint32
    [8, 16, 7],   // wkt_name: string
    [5, 1, 0],    // sport: enum
  ]));
  records.push(dataMsg(1, [
    u32(steps.length),
    nameBytes,
    u8(1), // sport = running
  ]));

  // ── WORKOUT STEPS (local 2) ──
  records.push(defMsg(2, WORKOUT_STEP_MESG_NUM, [
    [0, 4, 134],  // step_index (message_index): uint32
    [3, 4, 134],  // duration_value: uint32
    [5, 4, 134],  // target_value: uint32
    [6, 4, 134],  // custom_target_value_low: uint32
    [7, 4, 134],  // custom_target_value_high: uint32
    [2, 1, 0],    // duration_type: enum
    [4, 1, 0],    // target_type: enum
    [8, 1, 0],    // intensity: enum
    [1, 16, 7],   // wkt_step_name: string
  ]));

  steps.forEach((step, idx) => {
    // duration_type: 0=time(ms), 1=distance(m)
    let durType, durValue;
    if (step.durationType === "distance") {
      durType = 1;
      durValue = Math.round(step.distance * 1000); // km → m
    } else {
      durType = 0;
      durValue = Math.round(step.duration * 60 * 1000); // min → ms
    }

    // target_type: 0=speed(mm/s), 1=heartrate, 6=open, 2=cadence
    let targetType, targetLow, targetHigh;
    if (step.targetType === "pace") {
      targetType = 0; // speed
      // pace min/km → mm/s: speed = 1000000 / (pace_seconds)
      const paceLowSec = step.paceHigh * 60; // slower pace = lower speed = high sec
      const paceHighSec = step.paceLow * 60;
      targetLow = Math.round(1000000 / paceLowSec);
      targetHigh = Math.round(1000000 / paceHighSec);
    } else {
      targetType = 6; // open
      targetLow = 0;
      targetHigh = 0;
    }

    // intensity: 0=active, 1=rest, 2=warmup, 3=cooldown
    const intensityMap = { active: 0, rest: 1, warmup: 2, cooldown: 3 };
    const intensity = intensityMap[step.intensity] ?? 0;

    const stepNameBytes = [];
    const sn = (step.name || "Step").substring(0, 15);
    for (let i = 0; i < 16; i++) stepNameBytes.push(i < sn.length ? sn.charCodeAt(i) : 0);

    records.push(dataMsg(2, [
      u32(idx),
      u32(durValue),
      u32(targetType === 0 ? targetLow : 0), // speed low stored in target_value when no custom
      u32(targetLow),
      u32(targetHigh),
      u8(durType),
      u8(targetType),
      u8(intensity),
      stepNameBytes,
    ]));
  });

  // ── Assemble bytes ──
  const dataBytes = records.flat();

  // FIT file header (14 bytes)
  const dataSize = dataBytes.length;
  const header = [
    14,           // header size
    0x10,         // protocol version
    ...u16(2132), // profile version
    ...u32(dataSize),
    0x2E, 0x46, 0x49, 0x54, // ".FIT"
  ];
  const headerCRC = computeCRC(header);
  const fullHeader = [...header, ...u16(headerCRC)];

  const allData = [...fullHeader, ...dataBytes];
  const dataCRC = computeCRC(allData);
  const final = [...allData, ...u16(dataCRC)];

  return new Uint8Array(final);
}

// ─── PRESET WORKOUTS ────────────────────────────────────────────────────────

const PRESETS = [
  {
    id: "interval",
    label: "🔴 Intervaltraining",
    name: "Interval 6x1km",
    steps: [
      { name: "Warming-up", intensity: "warmup", durationType: "time", duration: 15, targetType: "pace", paceLow: 6.0, paceHigh: 6.5 },
      { name: "Interval hard", intensity: "active", durationType: "distance", distance: 1, targetType: "pace", paceLow: 4.75, paceHigh: 5.0 },
      { name: "Herstel jog", intensity: "rest", durationType: "time", duration: 1.5, targetType: "pace", paceLow: 6.0, paceHigh: 6.5 },
      { name: "Interval hard", intensity: "active", durationType: "distance", distance: 1, targetType: "pace", paceLow: 4.75, paceHigh: 5.0 },
      { name: "Herstel jog", intensity: "rest", durationType: "time", duration: 1.5, targetType: "pace", paceLow: 6.0, paceHigh: 6.5 },
      { name: "Interval hard", intensity: "active", durationType: "distance", distance: 1, targetType: "pace", paceLow: 4.75, paceHigh: 5.0 },
      { name: "Herstel jog", intensity: "rest", durationType: "time", duration: 1.5, targetType: "pace", paceLow: 6.0, paceHigh: 6.5 },
      { name: "Interval hard", intensity: "active", durationType: "distance", distance: 1, targetType: "pace", paceLow: 4.75, paceHigh: 5.0 },
      { name: "Herstel jog", intensity: "rest", durationType: "time", duration: 1.5, targetType: "pace", paceLow: 6.0, paceHigh: 6.5 },
      { name: "Interval hard", intensity: "active", durationType: "distance", distance: 1, targetType: "pace", paceLow: 4.75, paceHigh: 5.0 },
      { name: "Herstel jog", intensity: "rest", durationType: "time", duration: 1.5, targetType: "pace", paceLow: 6.0, paceHigh: 6.5 },
      { name: "Interval hard", intensity: "active", durationType: "distance", distance: 1, targetType: "pace", paceLow: 4.75, paceHigh: 5.0 },
      { name: "Herstel jog", intensity: "rest", durationType: "time", duration: 1.5, targetType: "pace", paceLow: 6.0, paceHigh: 6.5 },
      { name: "Cooling-down", intensity: "cooldown", durationType: "time", duration: 10, targetType: "pace", paceLow: 6.0, paceHigh: 6.5 },
    ],
  },
  {
    id: "tempo",
    label: "🟠 Tempoloop",
    name: "Tempo 25min",
    steps: [
      { name: "Warming-up", intensity: "warmup", durationType: "time", duration: 15, targetType: "pace", paceLow: 5.75, paceHigh: 6.25 },
      { name: "Tempo", intensity: "active", durationType: "time", duration: 25, targetType: "pace", paceLow: 5.0, paceHigh: 5.17 },
      { name: "Cooling-down", intensity: "cooldown", durationType: "time", duration: 10, targetType: "pace", paceLow: 6.0, paceHigh: 6.5 },
    ],
  },
  {
    id: "easy",
    label: "🟢 Herstelloop",
    name: "Easy Run 50min",
    steps: [
      { name: "Easy lopen", intensity: "active", durationType: "time", duration: 50, targetType: "pace", paceLow: 6.25, paceHigh: 6.75 },
    ],
  },
  {
    id: "race",
    label: "🔵 Race Voorbereiding",
    name: "HM Simulatie",
    steps: [
      { name: "Warming-up", intensity: "warmup", durationType: "time", duration: 15, targetType: "pace", paceLow: 6.0, paceHigh: 6.25 },
      { name: "Race Pace Blok 1", intensity: "active", durationType: "distance", distance: 5, targetType: "pace", paceLow: 5.1, paceHigh: 5.25 },
      { name: "Herstel", intensity: "rest", durationType: "time", duration: 5, targetType: "pace", paceLow: 6.0, paceHigh: 6.5 },
      { name: "Race Pace Blok 2", intensity: "active", durationType: "distance", distance: 5, targetType: "pace", paceLow: 5.0, paceHigh: 5.17 },
      { name: "Cooling-down", intensity: "cooldown", durationType: "time", duration: 10, targetType: "pace", paceLow: 6.0, paceHigh: 6.5 },
    ],
  },
];

// ─── HELPERS ────────────────────────────────────────────────────────────────

function paceToStr(decimal) {
  const min = Math.floor(decimal);
  const sec = Math.round((decimal - min) * 60);
  return `${min}:${sec.toString().padStart(2, "0")}`;
}

function strToPace(str) {
  const [m, s] = str.split(":").map(Number);
  if (isNaN(m)) return NaN;
  return m + (s || 0) / 60;
}

function intensityColor(intensity) {
  return { warmup: "#f59e0b", cooldown: "#3b82f6", active: "#ef4444", rest: "#22c55e" }[intensity] || "#888";
}

function intensityLabel(intensity) {
  return { warmup: "Warming-up", cooldown: "Cooling-down", active: "Actief", rest: "Herstel" }[intensity] || intensity;
}

// ─── STEP EDITOR ROW ────────────────────────────────────────────────────────

function StepRow({ step, index, onChange, onDelete }) {
  const [paceLowStr, setPaceLowStr] = useState(paceToStr(step.paceLow));
  const [paceHighStr, setPaceHighStr] = useState(paceToStr(step.paceHigh));

  function commit(field, value) {
    onChange(index, { ...step, [field]: value });
  }

  return (
    <div style={{
      display: "grid",
      gridTemplateColumns: "28px 1fr 110px 1fr 100px 100px 28px",
      gap: "8px",
      alignItems: "center",
      padding: "10px 12px",
      background: "rgba(255,255,255,0.03)",
      borderRadius: "10px",
      border: "1px solid rgba(255,255,255,0.07)",
      marginBottom: "6px",
    }}>
      {/* Index */}
      <span style={{ color: "#666", fontSize: "12px", textAlign: "center" }}>{index + 1}</span>

      {/* Name */}
      <input
        value={step.name}
        onChange={e => commit("name", e.target.value)}
        style={inputStyle}
        placeholder="Naam"
      />

      {/* Intensity */}
      <select value={step.intensity} onChange={e => commit("intensity", e.target.value)} style={{ ...inputStyle, color: intensityColor(step.intensity) }}>
        <option value="warmup">Warming-up</option>
        <option value="active">Actief</option>
        <option value="rest">Herstel</option>
        <option value="cooldown">Cooling-down</option>
      </select>

      {/* Duration */}
      <div style={{ display: "flex", gap: "4px", alignItems: "center" }}>
        <select value={step.durationType} onChange={e => commit("durationType", e.target.value)} style={{ ...inputStyle, flex: 1 }}>
          <option value="time">Tijd (min)</option>
          <option value="distance">Afstand (km)</option>
        </select>
        <input
          type="number"
          value={step.durationType === "time" ? step.duration : step.distance}
          onChange={e => commit(step.durationType === "time" ? "duration" : "distance", parseFloat(e.target.value))}
          style={{ ...inputStyle, width: "54px" }}
          min="0"
          step="0.5"
        />
      </div>

      {/* Pace low */}
      <input
        value={paceLowStr}
        onChange={e => setPaceLowStr(e.target.value)}
        onBlur={() => {
          const v = strToPace(paceLowStr);
          if (!isNaN(v)) { commit("paceLow", v); setPaceLowStr(paceToStr(v)); }
        }}
        style={inputStyle}
        placeholder="5:00"
      />

      {/* Pace high */}
      <input
        value={paceHighStr}
        onChange={e => setPaceHighStr(e.target.value)}
        onBlur={() => {
          const v = strToPace(paceHighStr);
          if (!isNaN(v)) { commit("paceHigh", v); setPaceHighStr(paceToStr(v)); }
        }}
        style={inputStyle}
        placeholder="5:30"
      />

      {/* Delete */}
      <button onClick={() => onDelete(index)} style={{
        background: "none", border: "none", cursor: "pointer",
        color: "#ef4444", fontSize: "16px", padding: "0", lineHeight: 1,
      }}>×</button>
    </div>
  );
}

const inputStyle = {
  background: "rgba(255,255,255,0.06)",
  border: "1px solid rgba(255,255,255,0.1)",
  borderRadius: "7px",
  color: "#e8e8e8",
  padding: "6px 9px",
  fontSize: "13px",
  width: "100%",
  outline: "none",
  boxSizing: "border-box",
};

// ─── MAIN APP ────────────────────────────────────────────────────────────────

export default function App() {
  const [selectedPreset, setSelectedPreset] = useState(null);
  const [workoutName, setWorkoutName] = useState("");
  const [steps, setSteps] = useState([]);
  const [downloaded, setDownloaded] = useState(false);
  const [showInstructions, setShowInstructions] = useState(false);

  function loadPreset(preset) {
    setSelectedPreset(preset.id);
    setWorkoutName(preset.name);
    setSteps(preset.steps.map(s => ({ ...s })));
    setDownloaded(false);
  }

  function updateStep(idx, newStep) {
    setSteps(prev => prev.map((s, i) => i === idx ? newStep : s));
  }

  function deleteStep(idx) {
    setSteps(prev => prev.filter((_, i) => i !== idx));
  }

  function addStep() {
    setSteps(prev => [...prev, {
      name: "Nieuwe stap",
      intensity: "active",
      durationType: "time",
      duration: 10,
      distance: 1,
      targetType: "pace",
      paceLow: 5.5,
      paceHigh: 6.0,
    }]);
  }

  function downloadFit() {
    const bytes = writeFitFile(workoutName, steps);
    const blob = new Blob([bytes], { type: "application/octet-stream" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = workoutName.replace(/\s+/g, "_") + ".fit";
    a.click();
    URL.revokeObjectURL(url);
    setDownloaded(true);
    setShowInstructions(true);
  }

  const hasSteps = steps.length > 0 && workoutName.trim();

  return (
    <div style={{
      minHeight: "100vh",
      background: "#0d0d0f",
      color: "#e8e8e8",
      fontFamily: "'DM Mono', 'Courier New', monospace",
      padding: "32px 16px",
    }}>
      <div style={{ maxWidth: "820px", margin: "0 auto" }}>

        {/* Header */}
        <div style={{ marginBottom: "36px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "12px", marginBottom: "6px" }}>
            <div style={{
              width: "36px", height: "36px", borderRadius: "50%",
              background: "linear-gradient(135deg, #1de9b6, #00b0ff)",
              display: "flex", alignItems: "center", justifyContent: "center",
              fontSize: "18px",
            }}>⌚</div>
            <h1 style={{ margin: 0, fontSize: "22px", fontWeight: "700", letterSpacing: "-0.5px" }}>
              Garmin Workout Builder
            </h1>
          </div>
          <p style={{ margin: 0, color: "#666", fontSize: "13px" }}>
            Forerunner 255 · Exporteer direct als .FIT bestand
          </p>
        </div>

        {/* Preset buttons */}
        <div style={{ marginBottom: "28px" }}>
          <p style={{ margin: "0 0 10px", fontSize: "12px", color: "#666", textTransform: "uppercase", letterSpacing: "1px" }}>
            Kies een preset
          </p>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
            {PRESETS.map(p => (
              <button
                key={p.id}
                onClick={() => loadPreset(p)}
                style={{
                  padding: "9px 16px",
                  borderRadius: "20px",
                  border: selectedPreset === p.id ? "1.5px solid #1de9b6" : "1.5px solid rgba(255,255,255,0.1)",
                  background: selectedPreset === p.id ? "rgba(29,233,182,0.12)" : "rgba(255,255,255,0.04)",
                  color: selectedPreset === p.id ? "#1de9b6" : "#aaa",
                  fontSize: "13px",
                  cursor: "pointer",
                  transition: "all 0.15s",
                }}
              >{p.label}</button>
            ))}
          </div>
        </div>

        {/* Workout name */}
        {steps.length > 0 && (
          <div style={{ marginBottom: "20px" }}>
            <label style={{ fontSize: "12px", color: "#666", textTransform: "uppercase", letterSpacing: "1px", display: "block", marginBottom: "6px" }}>
              Workout naam
            </label>
            <input
              value={workoutName}
              onChange={e => setWorkoutName(e.target.value)}
              style={{ ...inputStyle, fontSize: "15px", padding: "10px 14px", maxWidth: "340px" }}
              maxLength={16}
              placeholder="Max 16 tekens"
            />
          </div>
        )}

        {/* Steps */}
        {steps.length > 0 && (
          <div style={{ marginBottom: "20px" }}>
            {/* Column headers */}
            <div style={{
              display: "grid",
              gridTemplateColumns: "28px 1fr 110px 1fr 100px 100px 28px",
              gap: "8px",
              padding: "0 12px",
              marginBottom: "6px",
            }}>
              {["#", "Naam", "Type", "Duur", "Tempo laag", "Tempo hoog", ""].map((h, i) => (
                <span key={i} style={{ fontSize: "11px", color: "#555", textTransform: "uppercase", letterSpacing: "0.5px" }}>{h}</span>
              ))}
            </div>

            {steps.map((step, idx) => (
              <StepRow key={idx} step={step} index={idx} onChange={updateStep} onDelete={deleteStep} />
            ))}

            <button onClick={addStep} style={{
              marginTop: "8px",
              background: "none",
              border: "1.5px dashed rgba(255,255,255,0.15)",
              borderRadius: "10px",
              color: "#666",
              padding: "9px 20px",
              cursor: "pointer",
              fontSize: "13px",
              width: "100%",
              transition: "all 0.15s",
            }}>+ Stap toevoegen</button>
          </div>
        )}

        {/* Download button */}
        {hasSteps && (
          <div style={{ marginTop: "24px" }}>
            <button
              onClick={downloadFit}
              style={{
                background: "linear-gradient(135deg, #1de9b6, #00b0ff)",
                border: "none",
                borderRadius: "12px",
                color: "#000",
                fontFamily: "inherit",
                fontWeight: "700",
                fontSize: "15px",
                padding: "14px 32px",
                cursor: "pointer",
                letterSpacing: "0.3px",
              }}
            >
              ↓ Download .FIT bestand
            </button>
            <span style={{ marginLeft: "14px", fontSize: "12px", color: "#555" }}>
              {workoutName}.fit · {steps.length} stappen
            </span>
          </div>
        )}

        {/* Instructions */}
        {showInstructions && (
          <div style={{
            marginTop: "28px",
            background: "rgba(29,233,182,0.07)",
            border: "1px solid rgba(29,233,182,0.2)",
            borderRadius: "14px",
            padding: "20px 24px",
          }}>
            <p style={{ margin: "0 0 12px", color: "#1de9b6", fontSize: "13px", fontWeight: "700", textTransform: "uppercase", letterSpacing: "1px" }}>
              ✓ Bestand klaar — zo zet je het op je horloge
            </p>
            <ol style={{ margin: 0, paddingLeft: "18px", fontSize: "13px", color: "#aaa", lineHeight: "2" }}>
              <li>Sluit je Forerunner 255 aan via USB</li>
              <li>Open de schijf <strong style={{ color: "#e8e8e8" }}>GARMIN</strong> in je bestandsbeheer</li>
              <li>Kopieer het .FIT bestand naar <strong style={{ color: "#e8e8e8" }}>GARMIN / NewFiles</strong></li>
              <li>Verwijder de USB-verbinding — het horloge verplaatst het automatisch</li>
              <li>Op je horloge: <strong style={{ color: "#e8e8e8" }}>Training → Workouts → {workoutName}</strong></li>
            </ol>
          </div>
        )}

        {/* Empty state */}
        {steps.length === 0 && (
          <div style={{
            textAlign: "center",
            padding: "60px 20px",
            color: "#444",
            fontSize: "14px",
            border: "1.5px dashed rgba(255,255,255,0.07)",
            borderRadius: "16px",
          }}>
            <div style={{ fontSize: "40px", marginBottom: "12px" }}>🏃</div>
            Kies een preset hierboven om te beginnen,<br />of bouw een workout vanaf nul.
          </div>
        )}

      </div>
    </div>
  );
}
