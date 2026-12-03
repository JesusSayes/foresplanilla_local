import React from "react";
import { Card, CardContent } from "@/components/ui/card";
import LoanConceptSelect from "@/components/loans/LoanConceptSelect";

// Conceptos del catálogo que heredan los préstamos NUEVOS de cada tipo.
// Personal, Escolar y Vacaciones clasifican el préstamo: los tres pueden usar los
// mismos conceptos, incluso un único descuento para cuotas de dinero y de compra.
export default function LoanTypeConceptsCard({ loanTypes = [], catalog = [], onUpdate }) {
  return (
    <Card className="border-0 shadow-lg mb-6">
      <details>
        <summary className="cursor-pointer p-6 font-bold">Conceptos de préstamos por tipo</summary>
        <div className="border-t bg-slate-50/50 px-6 py-4">
          <p className="text-sm text-slate-600">
            Personal, Escolar y Vacaciones clasifican el préstamo y pueden usar los mismos conceptos.
            Las cuotas de dinero y de compra pueden compartir un único concepto de descuento.
            Esta configuración se hereda solo al registrar préstamos nuevos; los existentes se editan individualmente.
          </p>
        </div>
        <CardContent className="p-6 space-y-3">
          {loanTypes.length === 0 ? (
            <p className="text-sm text-slate-500">No hay tipos de préstamo registrados.</p>
          ) : loanTypes.map(type => (
            <div key={type.id} className="grid grid-cols-1 md:grid-cols-4 gap-3 items-end border border-slate-200 rounded-lg p-3">
              <p className="text-sm font-semibold text-slate-900">{type.name}</p>
              <LoanConceptSelect
                label="Entrega del capital"
                conceptFunction="prestamo_entrega"
                catalog={catalog}
                value={type.disbursement_concept_id}
                onChange={(v) => onUpdate(type.id, { disbursement_concept_id: v })}
              />
              <LoanConceptSelect
                label="Cuota de dinero"
                conceptFunction="prestamo_cuota"
                catalog={catalog}
                value={type.installment_concept_id}
                onChange={(v) => onUpdate(type.id, { installment_concept_id: v })}
              />
              <LoanConceptSelect
                label="Cuota de compra"
                conceptFunction="compra_cuota"
                catalog={catalog}
                value={type.purchase_concept_id}
                onChange={(v) => onUpdate(type.id, { purchase_concept_id: v })}
              />
            </div>
          ))}
        </CardContent>
      </details>
    </Card>
  );
}