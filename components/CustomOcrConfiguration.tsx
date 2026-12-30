"use client";

import Card from "./Card";
import styles from "./ModelConfiguration.module.css";

interface CustomOcrConfigurationProps {
  visionModels: string[];
  selectedVisionModel: string;
  customOcrEnabled: boolean;
  onVisionModelChange: (model: string) => void;
  onEnabledChange: (enabled: boolean) => void;
  onSave: () => void;
  isSaving: boolean;
}

export default function CustomOcrConfiguration({
  visionModels,
  selectedVisionModel,
  customOcrEnabled,
  onVisionModelChange,
  onEnabledChange,
  onSave,
  isSaving,
}: CustomOcrConfigurationProps) {
  return (
    <Card title="Vision Model (Document OCR)">
      <div className={styles.formGroup}>
        <label htmlFor="visionModel">Vision Model</label>
        <select
          id="visionModel"
          value={selectedVisionModel}
          onChange={(e) => onVisionModelChange(e.target.value)}
          className={styles.select}
          disabled={isSaving}
        >
          <option value="">Select a vision model...</option>
          {visionModels.length === 0 ? (
            <option disabled>No vision models available</option>
          ) : (
            visionModels.map((model) => (
              <option key={model} value={model}>
                {model}
              </option>
            ))
          )}
        </select>
        <p className={styles.helpText}>
          Used by the document library to read scans and photos (OCR) and to
          fill in each document's title, type, sender, date and tags. Look for
          models with "vision", "vl", "llava" or "qwen2-vl" in their names.
        </p>
      </div>

      <button
        onClick={onSave}
        disabled={isSaving || !selectedVisionModel}
        className={styles.saveButton}
      >
        {isSaving ? "Saving..." : "Save OCR Settings"}
      </button>
    </Card>
  );
}
