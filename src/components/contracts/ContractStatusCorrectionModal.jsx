import React, { useEffect, useState } from "react";
import { base44 } from "@/api/base44Client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { AlertTriangle, CheckCircle, Loader2, ShieldCheck, X } from "lucide-react";
import { toast } from "sonner";

/**
 * Corrección revisable de estados de contrato que no coinciden con sus fechas.
 * Solo cambia el estado; nunca fechas, remuneraciones ni firmas.
 */
export default function ContractStatusCorrectionModal({ open, onClose, onApplied }) {
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [proposals, setProposals] = useState([]);
  const [conflicts, setConflicts] = useState([]);
  const [selected, setSelected] = useState(new Set());

  const load = async () => {
    setLoading(true);
    try {
      const res = await base44.functions.invoke("actualizarEstadosContratos", { mode: "preview" });
      const data = res?.data || {};
      const list = data.proposals || [];
      setProposals(list);
      setConflicts(data.conflicts || []);
      setSelected(new Set(list.filter((p) => p.applicable).map((p) => p.id)));
    } catch (error) {
      toast.error(error?.response?.data?.error || "No se pudo revisar los estados de contrato");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) load();
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!open) return null;

  const toggle = (id) => {
    setSelected((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  const handleApply = async () => {
    const corrections = proposals
      .filter((p) => selected.has(p.id) && p.applicable)
      .map((p) => ({ id: p.id, to: p.to }));
    if (corrections.length === 0) return;

    setApplying(true);
    try {
      const res = await base44.functions.invoke("actualizarEstadosContratos", {
        mode: "apply",
        corrections,
      });
      const applied = res?.data?.applied?.length || 0;
      const skipped = res?.data?.skipped?.length || 0;
      if (applied > 0) toast.success(`${applied} contrato(s) corregido(s)`);
      if (skipped > 0) toast.warning(`${skipped} contrato(s) no requerían corrección al momento de aplicar`);
      if (onApplied) onApplied();
      await load();
    } catch (error) {
      toast.error(error?.response?.data?.error || "No se pudo aplicar la corrección");
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-[100] p-4">
      <Card className="max-w-3xl w-full max-h-[92vh] flex flex-col overflow-hidden">
        <CardHeader className="border-b bg-slate-50">
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="p-2 bg-indigo-100 rounded-lg">
                <ShieldCheck className="w-5 h-5 text-indigo-600" />
              </div>
              <div>
                <CardTitle className="text-lg font-bold">Revisar estados de contrato</CardTitle>
                <p className="text-sm text-slate-500">
                  Contratos cuyo estado no coincide con sus fechas. Solo se corrige el estado.
                </p>
              </div>
            </div>
            <Button variant="ghost" size="icon" onClick={onClose} disabled={applying}>
              <X className="w-5 h-5" />
            </Button>
          </div>
        </CardHeader>

        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          {loading ? (
            <div className="flex items-center justify-center py-10 text-slate-500 gap-2">
              <Loader2 className="w-5 h-5 animate-spin" /> Revisando contratos...
            </div>
          ) : proposals.length === 0 && conflicts.length === 0 ? (
            <div className="flex items-center gap-2 text-sm text-green-800 bg-green-50 border border-green-200 rounded-lg p-3">
              <CheckCircle className="w-4 h-4 shrink-0" />
              <p>No hay estados inconsistentes ni superposiciones detectadas.</p>
            </div>
          ) : (
            <>
              {proposals.length > 0 && (
                <div className="space-y-2">
                  {proposals.map((p) => (
                    <div
                      key={p.id}
                      className={`p-3 border rounded-lg ${
                        p.applicable ? "border-slate-200 bg-white" : "border-amber-200 bg-amber-50/40"
                      }`}
                    >
                      <div className="flex items-start gap-3">
                        <Checkbox
                          className="mt-1"
                          checked={selected.has(p.id)}
                          disabled={!p.applicable || applying}
                          onCheckedChange={() => toggle(p.id)}
                        />
                        <div className="flex-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-slate-900 truncate">
                              {p.employee || p.contract_number}
                            </span>
                            <Badge variant="outline">#{p.contract_number}</Badge>
                            <Badge className="bg-slate-100 text-slate-700">{p.from}</Badge>
                            <span className="text-slate-400">→</span>
                            <Badge className="bg-indigo-100 text-indigo-700">{p.to}</Badge>
                            {!p.applicable && (
                              <Badge className="bg-amber-100 text-amber-800">
                                <AlertTriangle className="w-3 h-3 mr-1" /> Revisar
                              </Badge>
                            )}
                          </div>
                          <p className="text-xs text-slate-600 mt-1">
                            Vigencia: {p.start_date || "sin inicio"} → {p.end_date || "sin fin"}
                          </p>
                          <p className="text-xs text-slate-500 mt-1">{p.reason}</p>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {conflicts.length > 0 && (
                <div className="border border-amber-200 bg-amber-50 rounded-lg p-3">
                  <p className="text-sm font-semibold text-amber-900 mb-1">
                    {conflicts.length} superposición(es) de fechas detectada(s)
                  </p>
                  <p className="text-xs text-amber-800 mb-2">
                    No se corrigen automáticamente: revisa las fechas y define manualmente cuál contrato rige.
                  </p>
                  <ul className="space-y-1">
                    {conflicts.slice(0, 10).map((c, i) => (
                      <li key={i} className="text-xs text-amber-900">
                        {c.employee}: #{c.contracts[0]} ({c.ranges[0]}) y #{c.contracts[1]} ({c.ranges[1]})
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
        </div>

        <div className="px-6 py-4 border-t bg-slate-50 flex items-center justify-between gap-3">
          <p className="text-sm text-slate-600">
            {selected.size} corrección(es) seleccionada(s)
          </p>
          <div className="flex gap-3">
            <Button variant="outline" onClick={onClose} disabled={applying}>
              Cerrar
            </Button>
            <Button
              className="bg-indigo-600 hover:bg-indigo-700"
              onClick={handleApply}
              disabled={applying || loading || selected.size === 0}
            >
              {applying ? (
                <>
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" /> Aplicando...
                </>
              ) : (
                `Aplicar correcciones (${selected.size})`
              )}
            </Button>
          </div>
        </div>
      </Card>
    </div>
  );
}