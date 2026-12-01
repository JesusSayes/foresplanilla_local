import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { AlertTriangle, CheckCircle2, Copy } from "lucide-react";
import { toast } from "sonner";
import { CONCEPT_FUNCTIONS } from "@/lib/payrollConceptCatalog";
import { SUGGESTED_CONCEPTS, findAutoSourceConcept } from "@/lib/vacationAdvancePayroll";

/**
 * Definiciones de los dos conceptos generales que pagan la venta de vacaciones y el
 * adelanto de gratificación. Se muestran completas para poder copiarlas a otra base
 * de datos; el sistema las usa por su función, no por un código fijo.
 */
export default function AutoConceptsCard({ catalog = [] }) {
  const copiar = async (concept) => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(concept, null, 2));
      toast.success(`Definición de ${concept.concept_name} copiada`);
    } catch (error) {
      toast.error("No se pudo copiar la definición");
    }
  };

  return (
    <Card className="border-0 shadow-lg mb-6">
      <CardContent className="p-5">
        <div className="mb-4">
          <h3 className="text-sm font-bold text-slate-900">Conceptos generales automáticos</h3>
          <p className="text-xs text-slate-600 mt-1">
            La venta de vacaciones y el adelanto de gratificación se pagan solos al generar la planilla
            del período indicado en cada registro. Solo requieren estos dos conceptos generales.
          </p>
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          {SUGGESTED_CONCEPTS.map((suggested) => {
            const current = findAutoSourceConcept(catalog, suggested.concept_function);
            const conectado = Boolean(current && current.is_active !== false);
            return (
              <div key={suggested.concept_function} className="border border-slate-200 rounded-lg p-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-semibold text-slate-900 text-sm">
                      <span className="font-mono text-indigo-600">{suggested.concept_code}</span>{" "}
                      {suggested.concept_name}
                    </p>
                    <p className="text-xs text-slate-500 mt-0.5">
                      {CONCEPT_FUNCTIONS[suggested.concept_function]?.label} · {suggested.concept_type} ·{" "}
                      {suggested.applies_to_payroll_types.join(", ")}
                    </p>
                  </div>
                  <Button variant="ghost" size="icon" title="Copiar definición" onClick={() => copiar(suggested)}>
                    <Copy className="w-4 h-4" />
                  </Button>
                </div>

                <p className="text-xs text-slate-600 mt-2">{suggested.description}</p>

                <div className="mt-3">
                  {conectado ? (
                    <Badge className="bg-green-100 text-green-700">
                      <CheckCircle2 className="w-3 h-3 mr-1" /> Conectado
                    </Badge>
                  ) : (
                    <Badge className="bg-amber-100 text-amber-800">
                      <AlertTriangle className="w-3 h-3 mr-1" /> Falta crear este concepto general
                    </Badge>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}