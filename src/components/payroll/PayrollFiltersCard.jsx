import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Eye, Search } from "lucide-react";
import { format } from "date-fns";
import { es } from "date-fns/locale";

export default function PayrollFiltersCard({
  payrollType,
  onPayrollTypeChange,
  selectedMonth,
  onMonthChange,
  selectedYear,
  onYearChange,
  departmentFilter,
  onDepartmentChange,
  departments = [],
  searchTerm,
  onSearchChange,
  canCreate,
  onPreview,
  isCalculating,
  payrollDataLoading,
  quincenalPercentage = 40,
  quincenalCutoffDay = 7,
}) {
  return (
    <Card className="border-0 shadow-lg mb-6">
      <CardContent className="p-5">
        <div className="flex flex-wrap items-end gap-4">
          {/* Tipo de Planilla */}
          <div className="flex-1 min-w-[160px]">
            <Label className="text-xs font-semibold text-slate-600 mb-1 block">Tipo de Planilla</Label>
            <Select value={payrollType} onValueChange={onPayrollTypeChange}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="Quincenal">Quincenal (Adelanto)</SelectItem>
                <SelectItem value="Mensual">Mensual (Final)</SelectItem>
                <SelectItem value="Adicional">Adicional (Extraordinaria)</SelectItem>
                <SelectItem value="SNP">SNP (Servicios No Personales)</SelectItem>
              </SelectContent>
            </Select>
            {payrollType === "Quincenal" && (
              <p className="text-xs text-amber-600 mt-1">
                {quincenalPercentage}% del sueldo base · Hasta el día {quincenalCutoffDay}
              </p>
            )}
            {payrollType === "Mensual" && (
              <p className="text-xs text-blue-600 mt-1">Se descontará el adelanto quincenal si existe</p>
            )}
          </div>

          {/* Mes */}
          <div className="min-w-[130px]">
            <Label className="text-xs font-semibold text-slate-600 mb-1 block">Mes</Label>
            <Select value={String(selectedMonth)} onValueChange={(v) => onMonthChange(parseInt(v))}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {Array.from({ length: 12 }, (_, i) => (
                  <SelectItem key={i + 1} value={String(i + 1)}>
                    {format(new Date(2024, i), 'MMMM', { locale: es })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Año */}
          <div className="min-w-[100px]">
            <Label className="text-xs font-semibold text-slate-600 mb-1 block">Año</Label>
            <Select value={String(selectedYear)} onValueChange={(v) => onYearChange(parseInt(v))}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {[2023, 2024, 2025, 2026].map(year => (
                  <SelectItem key={year} value={String(year)}>{year}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Departamento */}
          <div className="min-w-[150px]">
            <Label className="text-xs font-semibold text-slate-600 mb-1 block">Departamento</Label>
            <Select value={departmentFilter} onValueChange={onDepartmentChange}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Todos</SelectItem>
                {departments.map(dept => (
                  <SelectItem key={dept} value={dept}>{dept}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Buscar Empleado */}
          <div className="flex-1 min-w-[180px]">
            <Label className="text-xs font-semibold text-slate-600 mb-1 block">Buscar Empleado</Label>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-slate-400 w-4 h-4" />
              <Input placeholder="Nombre o código..." value={searchTerm} onChange={(e) => onSearchChange(e.target.value)} className="pl-9" />
            </div>
          </div>

          {/* Vista Previa */}
          {canCreate && (
            <div className="flex items-end">
              <Button onClick={onPreview} className="bg-indigo-600 hover:bg-indigo-700 whitespace-nowrap" disabled={payrollDataLoading || isCalculating}>
                <Eye className="w-4 h-4 mr-2" />{isCalculating ? "Calculando..." : "Vista Previa"}
              </Button>
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}