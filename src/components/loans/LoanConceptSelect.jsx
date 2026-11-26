import React from "react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { conceptDescription, isEmployerDefinedCode } from "@/lib/payrollConceptCatalog";

// Selector de un concepto del catálogo para una función del sistema (entrega de
// capital, cuota de préstamo, descuento por compra). Se guarda el identificador del
// concepto, nunca el código ni el nombre.
export default function LoanConceptSelect({ label, value, onChange, catalog = [], conceptType = "", disabled = false }) {
  const options = (catalog || []).filter(concept => !conceptType || concept.concept_type === conceptType);

  return (
    <div>
      <label className="block text-xs font-semibold text-slate-700 mb-1">{label}</label>
      <Select value={value || "none"} onValueChange={(v) => onChange(v === "none" ? "" : v)} disabled={disabled}>
        <SelectTrigger>
          <SelectValue placeholder="Sin asociar" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="none">Sin asociar</SelectItem>
          {options.map(concept => (
            <SelectItem key={concept.id} value={concept.id} disabled={concept.is_active === false}>
              {`${concept.concept_code ? `${concept.concept_code} — ` : ""}${conceptDescription(concept)}`}
              {isEmployerDefinedCode(concept.concept_code) ? " · definido por el empleador" : ""}
              {concept.is_active === false ? " · deshabilitado" : ""}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}