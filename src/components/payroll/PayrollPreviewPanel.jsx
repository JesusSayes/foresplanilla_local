import React from "react";
import { format } from "date-fns";
import { es } from "date-fns/locale";
import { AlertCircle, CheckCircle, Download, Plus } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { parseDateLima } from "@/lib/dateUtils";
import { safePayrollNumber } from "@/lib/payrollUtils";
import ContractAlertBanner from "@/components/payroll/ContractAlertBanner";
import PensionBlockedBanner from "@/components/payroll/PensionBlockedBanner";
import AbsenceReviewBanner from "@/components/payroll/AbsenceReviewBanner";
import MissingClockOutAlert from "@/components/payroll/MissingClockOutAlert";
import PayrollPreviewCard from "@/components/payroll/PayrollPreviewCard";

// Vista previa de la planilla: banners de validación, exportaciones, generación y
// el detalle por trabajador. Se extrajo de PayrollManagement para mantener el
// archivo principal por debajo del límite y conservar el mismo comportamiento.
export default function PayrollPreviewPanel({
  previewData = [],
  payrollType,
  selectedMonth,
  selectedYear,
  contractAlerts = { noApproved: [], conflicts: [] },
  pensionBlockedWorkers = [],
  absenceReviewDetails = [],
  missingClockOutDetails = [],
  loanConceptIssues = [],
  allEmployees = [],
  payrollConcepts = [],
  additionalConcepts = [],
  canViewAmounts = false,
  showConceptsFor = null,
  excludedEmployeesData = [],
  isCalculating = false,
  isGenerating = false,
  onClose,
  onDownloadPdf,
  onExportExcel,
  onGenerate,
  onAddConcept,
  onRemoveConcept,
  onRemoveEmployee,
  onAddEmployee,
  onViewPayslip,
  onRecalculate,
  onToggleConcepts,
}) {
  return (
    <Card className="border-0 shadow-lg">
      <CardHeader className="border-b">
        <div className="flex items-center justify-between">
          <div>
            <CardTitle className="text-xl font-bold">Vista Previa de Planilla</CardTitle>
            <p className="text-sm text-slate-600 mt-1">
              {payrollType} - {format(new Date(selectedYear, selectedMonth - 1), 'MMMM yyyy', { locale: es })}
            </p>
            <p className="text-xs text-indigo-600 mt-0.5 font-medium">
              📅 Período de cómputo: {previewData[0]?.attendance_period_start ? format(parseDateLima(previewData[0].attendance_period_start), "dd/MM/yyyy", { locale: es }) : "—"} → {previewData[0]?.attendance_period_end ? format(parseDateLima(previewData[0].attendance_period_end), "dd/MM/yyyy", { locale: es }) : "—"}
            </p>
          </div>
          <Button variant="ghost" size="icon" onClick={onClose}>
            ✕
          </Button>
        </div>
      </CardHeader>
      <CardContent className="p-6">
        <ContractAlertBanner noApproved={contractAlerts.noApproved} conflicts={contractAlerts.conflicts} />
        <PensionBlockedBanner workers={pensionBlockedWorkers} />
        <AbsenceReviewBanner pending={absenceReviewDetails} />
        <MissingClockOutAlert rows={missingClockOutDetails} />

        {/* Operaciones de préstamo sin concepto asociado: no se inventa ningún código. */}
        {loanConceptIssues.length > 0 && (
          <div className="mb-4 p-4 bg-amber-50 border border-amber-300 rounded-lg">
            <p className="text-sm font-bold text-amber-900 mb-1">
              Préstamos sin concepto configurado ({loanConceptIssues.length})
            </p>
            <p className="text-xs text-amber-800 mb-2">
              Asocia los conceptos en Gestión de Préstamos → Conceptos de préstamos por tipo. Sin esa
              asociación no se generó ningún concepto de préstamo ni se incorporó capital.
            </p>
            <ul className="list-disc pl-5 space-y-0.5">
              {loanConceptIssues.map((issue, idx) => (
                <li key={idx} className="text-xs text-amber-800">{issue}</li>
              ))}
            </ul>
          </div>
        )}

        <div className="mb-6 flex gap-3 flex-wrap">
          <Button onClick={onDownloadPdf} variant="outline" className="flex-1">
            <Download className="w-4 h-4 mr-2" />
            Descargar PDF
          </Button>
          <Button onClick={onExportExcel} variant="outline" className="flex-1 border-green-300 text-green-700 hover:bg-green-50">
            <Download className="w-4 h-4 mr-2" />
            Exportar Excel
          </Button>
          <Button onClick={onGenerate} className="flex-1 bg-green-600 hover:bg-green-700" disabled={isGenerating || isCalculating || loanConceptIssues.length > 0}>
            <CheckCircle className="w-4 h-4 mr-2" />
            {isCalculating ? "Calculando..." : isGenerating ? "Generando..." : "Confirmar y Generar"}
          </Button>
        </div>

        <div className="space-y-3 max-h-[600px] overflow-y-auto">
          {previewData.map((payslip) => (
            <PayrollPreviewCard
              key={payslip.employee_id}
              payslip={payslip}
              emp={allEmployees.find(e => e.id === payslip.employee_id)}
              payrollConcepts={payrollConcepts}
              additionalConcepts={additionalConcepts}
              canViewAmounts={canViewAmounts}
              selectedMonth={selectedMonth}
              selectedYear={selectedYear}
              contractAlert={contractAlerts.noApproved.find(w => w.employee_id === payslip.employee_id)}
              showConcepts={showConceptsFor === payslip.employee_id}
              onToggleConcepts={() => onToggleConcepts(payslip.employee_id)}
              onAddConcept={onAddConcept}
              onRemoveConcept={onRemoveConcept}
              onRemoveEmployee={() => onRemoveEmployee(payslip.employee_id)}
              onViewPayslip={() => onViewPayslip(payslip)}
              onRecalculate={onRecalculate}
            />
          ))}
        </div>

        {canViewAmounts && (
          <div className="mt-6 p-4 bg-indigo-50 border border-indigo-200 rounded-lg">
            <div className="flex items-center justify-between">
              <span className="font-bold text-slate-900 text-lg">Total General:</span>
              <span className="font-bold text-indigo-600 text-2xl">
                S/ {previewData.reduce((sum, p) => sum + safePayrollNumber(p.net_pay), 0).toFixed(2)}
              </span>
            </div>
            <p className="text-sm text-slate-600 mt-1">
              {previewData.length} empleados
            </p>
          </div>
        )}

        {/* Empleados No Incluidos */}
        {excludedEmployeesData.length > 0 && (
          <div className="mt-6 p-4 bg-amber-50 border border-amber-200 rounded-lg">
            <h4 className="font-bold text-amber-900 mb-3 flex items-center gap-2">
              <AlertCircle className="w-4 h-4" />
              Empleados No Incluidos ({excludedEmployeesData.length})
            </h4>
            <p className="text-xs text-amber-700 mb-3">
              Estos empleados no están incluidos en la planilla actual. Puede agregarlos o generar una planilla adicional para ellos.
            </p>
            <div className="space-y-2 max-h-48 overflow-y-auto">
              {excludedEmployeesData.map(emp => (
                <div key={emp.id} className="flex items-center justify-between bg-white p-2 rounded border border-amber-200">
                  <div>
                    <p className="text-sm font-semibold text-slate-900">
                      {emp.employee_code} - {emp.first_name} {emp.last_name}
                    </p>
                    <p className="text-xs text-slate-600">{emp.department_name}</p>
                  </div>
                  <Button size="sm" onClick={() => onAddEmployee(emp)} className="bg-green-600 hover:bg-green-700 text-xs">
                    <Plus className="w-3 h-3 mr-1" />
                    Agregar
                  </Button>
                </div>
              ))}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}