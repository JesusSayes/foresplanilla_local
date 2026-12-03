import React from "react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { conceptDescription, isEmployerDefinedCode, loanConceptOptions } from "@/lib/payrollConceptCatalog";

// Selector de un concepto del catálogo para una función del sistema (entrega de
// capital, cuota de préstamo, descuento por compra). Se guarda el identificador del
// concepto, nunca el código ni el nombre.
export default function LoanConceptSelect({ label, value, onChange, catalog = [], conceptFunction = "", disabled = false }) {
  const options = loanConceptOptions(catalog, conceptFunction);
  // Asociación guardada que ya no es elegible (histórica, inactiva o de otra
  // función): se muestra para revisión, sin borrarla ni sustituirla.
  const unavailableSelection = Boolean(value) && !options.some(concept => concept.id === value);
  const selected = unavailableSelection ? (catalog || []).find(concept => concept.id === value) : null;

  return (
    <div>
      <label className="block text-xs font-semibold text-slate-700 mb-1">{label}</label>
      <Select value={value || "none"} onValueChange={(v) => onChange(v === "none" ? "" : v)} disabled={disabled}>
        <SelectTrigger>
          <SelectValue placeholder="Sin asociar" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="none">Sin asociar</SelectItem>
          {unavailableSelection && (
            <SelectItem value={value} disabled>
              {selected
                ? `${selected.concept_code ? `${selected.concept_code} — ` : ""}${conceptDescription(selected)}`
                : "Concepto no disponible"}
              {" · revisar asociación"}
            </SelectItem>
          )}
          {options.map(concept => (
            <SelectItem key={concept.id} value={concept.id}>
              {`${concept.concept_code ? `${concept.concept_code} — ` : ""}${conceptDescription(concept)}`}
              {isEmployerDefinedCode(concept.concept_code) ? " · definido por el empleador" : ""}
              {concept.is_active === false ? " · deshabilitado" : ""}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {options.length === 0 && (
        <p className="text-xs text-amber-700 mt-1">
          Configura un concepto general activo con la función de préstamo correspondiente en Conceptos de Planilla.
        </p>
      )}
    </div>
  );
}