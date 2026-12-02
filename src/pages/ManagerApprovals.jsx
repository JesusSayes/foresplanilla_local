import React, { useState, useEffect } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { 
  CheckCircle, XCircle, Clock, Calendar, User, 
  FileText, AlertCircle, Search, Filter
} from "lucide-react";
import { format } from "date-fns";
import { es } from "date-fns/locale";
import { parseDateLima } from "@/lib/dateUtils";
import { toast } from "sonner";
import PermissionGuard from "../components/PermissionGuard";
import { usePermissions } from "@/components/hooks/usePermissions";

export default function ManagerApprovals() {
  const [currentUser, setCurrentUser] = useState(null);
  const [employee, setEmployee] = useState(null);
  const [filterStatus, setFilterStatus] = useState("Pendiente");
  const [searchTerm, setSearchTerm] = useState("");
  const [selectedRequest, setSelectedRequest] = useState(null);
  const [reviewAction, setReviewAction] = useState(null);
  const [reviewForm, setReviewForm] = useState({
    action: "",
    comments: "",
  });

  const queryClient = useQueryClient();
  const { permissions: userPermissions = [], loading: permissionsLoading } = usePermissions();

  useEffect(() => {
    const loadUserData = async () => {
      try {
        const user = await base44.auth.me();
        setCurrentUser(user);

        const employees = await base44.entities.Employee.filter({ 
          work_email: user.email 
        });
        
        if (employees && employees.length > 0) {
          setEmployee(employees[0]);
        }
      } catch (error) {
        console.error("Error loading user:", error);
      }
    };

    loadUserData();
  }, []);

  const isAdmin = userPermissions.includes("vacations.approve") ||
                   userPermissions.includes("vacations.view_all") ||
                   userPermissions.includes("vacations.manage") ||
                   userPermissions.includes("system.admin");

  const { data: allRequests = [], isLoading } = useQuery({
    queryKey: ["allVacationRequests", employee?.id, isAdmin],
    queryFn: async () => {
      if (!employee) return [];

      // Admin/super_admin: cargar todas las solicitudes
      if (isAdmin) {
        return await base44.entities.VacationRequest.list("-created_date", 500);
      }

      // Manager: cargar solicitudes de su departamento
      // Si tiene managed_team_ids, usar esos; si no, usar su departamento
      if (employee.managed_team_ids && employee.managed_team_ids.length > 0) {
        const requests = await base44.entities.VacationRequest.list("-created_date", 500);
        return requests.filter(r => employee.managed_team_ids.includes(r.employee_id));
      }

      if (employee.department_name) {
        const deptEmployees = await base44.entities.Employee.filter({
          department_name: employee.department_name,
        });
        const employeeIds = deptEmployees.map(e => e.id);
        const requests = await base44.entities.VacationRequest.list("-created_date", 500);
        return requests.filter(r => employeeIds.includes(r.employee_id));
      }

      return [];
    },
    enabled: !!employee,
  });

  const { data: employees = [] } = useQuery({
    queryKey: ["departmentEmployees", employee?.id, isAdmin],
    queryFn: async () => {
      if (!employee) return [];
      if (isAdmin) return await base44.entities.Employee.list("-created_date");
      if (employee.department_name) {
        return await base44.entities.Employee.filter({ department_name: employee.department_name });
      }
      return [];
    },
    enabled: !!employee,
  });

  // Extrae "yyyy-MM-dd" de forma segura desde cualquier formato de fecha
  const extractDateStr = (input) => {
    if (!input) return null;
    const s = String(input).trim();
    // Si ya es "yyyy-MM-dd" exacto, usarlo directo
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    // Para ISO datetime u otros formatos, parsear y leer en UTC
    const d = new Date(s);
    if (isNaN(d.getTime())) return null;
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, "0");
    const day = String(d.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  };

  // Obtiene horario programado del empleado para una fecha y día de semana específicos
  const getScheduledTimesForDate = (allSchedules, empId, empDeptName, dateStr) => {
    const dow = new Date(dateStr + "T00:00:00").getDay();
    const dayStarts = ["sunday_start","monday_start","tuesday_start","wednesday_start","thursday_start","friday_start","saturday_start"];
    const dayEnds   = ["sunday_end","monday_end","tuesday_end","wednesday_end","thursday_end","friday_end","saturday_end"];

    const candidates = allSchedules.filter(s => {
      if (!s.is_active) return false;
      const isForEmp  = s.employee_id === empId;
      const isForDept = !s.employee_id && empDeptName &&
        (s.departments?.includes(empDeptName) || s.department_name === empDeptName);
      return isForEmp || isForDept;
    });

    const empSchedules  = candidates.filter(s => s.employee_id === empId);
    const deptSchedules = candidates.filter(s => !s.employee_id);

    const findBest = (list) => {
      const valid = list.filter(s => {
        const from = s.effective_from || "0000-01-01";
        const to   = s.effective_to   || "9999-12-31";
        return from <= dateStr && to >= dateStr;
      });
      valid.sort((a, b) => (b.effective_from || "0000-01-01").localeCompare(a.effective_from || "0000-01-01"));
      return valid[0] || null;
    };

    const sched = findBest(empSchedules) || findBest(deptSchedules);
    if (!sched) return { start: "09:00", end: "18:00" };

    const start = sched[dayStarts[dow]] || null;
    const end   = sched[dayEnds[dow]]   || null;
    // Si no hay horario para ese día (día libre), usar valores genéricos
    if (!start || !end) return { start: "09:00", end: "18:00" };
    return { start, end };
  };

  // Crea/sobreescribe registros de asistencia para cada día del período de vacaciones
  // o permiso sin goce. Para permiso sin goce usa el status "Permiso sin goce" y
  // ajusta las horas según sea día completo o por horas.
  const createAttendanceRecordsForLeave = async (request) => {
    const startStr = extractDateStr(request.start_date);
    const endStr = extractDateStr(request.end_date);
    if (!startStr || !endStr) {
      console.error("[Asistencia] Fechas inválidas:", request.start_date, request.end_date);
      return;
    }

    const isSinGoce = request.request_type === "Permiso sin goce";
    const isFullDay = request.is_full_day !== false; // default true

    // Obtener horarios y datos del empleado
    const [allSchedules, empData] = await Promise.all([
      base44.entities.WorkSchedule.list("-created_date"),
      base44.entities.Employee.filter({ id: request.employee_id }),
    ]);
    const emp = empData?.[0] || null;
    const empDeptName = emp?.department_name || null;

    // Generar todas las fechas del período usando UTC noon para evitar desfases de TZ
    const allDates = [];
    const [sy, sm, sd] = startStr.split("-").map(Number);
    const [ey, em, ed] = endStr.split("-").map(Number);
    let cur = new Date(Date.UTC(sy, sm - 1, sd, 12, 0, 0));
    const endUTC = new Date(Date.UTC(ey, em - 1, ed, 12, 0, 0));
    while (cur <= endUTC) {
      const y = cur.getUTCFullYear();
      const m = String(cur.getUTCMonth() + 1).padStart(2, "0");
      const d = String(cur.getUTCDate()).padStart(2, "0");
      allDates.push(`${y}-${m}-${d}`);
      cur = new Date(cur.getTime() + 24 * 60 * 60 * 1000);
    }

    // Buscar registros existentes del empleado
    const allExisting = await base44.entities.AttendanceRecord.filter({
      employee_id: request.employee_id,
    });
    const existingByDate = {};
    allExisting.forEach(r => {
      const normalizedDate = extractDateStr(r.date) || r.date;
      existingByDate[normalizedDate] = r;
    });

    // Horas solicitadas para permiso sin goce por horas
    const hoursRequested = Number(request.hours_requested || 0);

    const buildPayload = (dateStr) => {
      const { start, end } = getScheduledTimesForDate(allSchedules, request.employee_id, empDeptName, dateStr);
      const [sh, sm2] = start.split(":").map(Number);
      const [eh, em2] = end.split(":").map(Number);
      const scheduledWorkedHours = Math.max(0, ((eh * 60 + em2) - (sh * 60 + sm2)) / 60);

      // Permiso sin goce: status dedicado, no cuenta como falta ni trabajado
      if (isSinGoce) {
        if (isFullDay) {
          // Día completo: no se trabajó, no se descuenta como falta (el descuento
          // viene del prorrateo al restar el día de worked_days en nómina).
          return {
            employee_id: request.employee_id,
            date: dateStr,
            clock_in: null,
            clock_out: null,
            scheduled_start: start,
            scheduled_end: end,
            worked_hours: 0,
            regular_hours: 0,
            overtime_hours_25: 0,
            overtime_hours_35: 0,
            overtime_hours_100: 0,
            overtime_authorized: false,
            is_late: false,
            late_minutes: 0,
            is_absent: false,
            status: "Permiso sin goce",
            notes: "Permiso sin goce (día completo)",
          };
        }
        // Por horas: se trabajó el día menos las horas de permiso. El descuento
        // monetario viene del PayrollConcept; aquí solo ajustamos las horas.
        const adjustedHours = Math.max(0, scheduledWorkedHours - hoursRequested);
        return {
          employee_id: request.employee_id,
          date: dateStr,
          clock_in: start,
          clock_out: end,
          scheduled_start: start,
          scheduled_end: end,
          worked_hours: adjustedHours,
          regular_hours: adjustedHours,
          overtime_hours_25: 0,
          overtime_hours_35: 0,
          overtime_hours_100: 0,
          overtime_authorized: false,
          is_late: false,
          late_minutes: 0,
          is_absent: false,
          status: "Permiso sin goce",
          notes: `Permiso sin goce (horas): ${request.time_start || ""} - ${request.time_end || ""}`,
        };
      }

      // Vacaciones / Permiso con goce / Licencia médica: status "Vacaciones"
      return {
        employee_id: request.employee_id,
        date: dateStr,
        clock_in: start,
        clock_out: end,
        scheduled_start: start,
        scheduled_end: end,
        worked_hours: scheduledWorkedHours,
        regular_hours: scheduledWorkedHours,
        overtime_hours_25: 0,
        overtime_hours_35: 0,
        overtime_hours_100: 0,
        overtime_authorized: false,
        is_late: false,
        late_minutes: 0,
        is_absent: false,
        status: "Vacaciones",
        notes: `${request.request_type} aprobado`,
      };
    };

    let created = 0;
    let updated = 0;
    for (const dateStr of allDates) {
      if (existingByDate[dateStr]) {
        await base44.entities.AttendanceRecord.update(existingByDate[dateStr].id, buildPayload(dateStr));
        updated++;
      } else {
        await base44.entities.AttendanceRecord.create(buildPayload(dateStr));
        created++;
      }
    }
    console.log(`[Asistencia] ${request.request_type}: ${created} creados, ${updated} actualizados.`);
  };

  // Crea un PayrollConcept de descuento para permiso sin goce POR HORAS.
  // Evita duplicados verificando si ya existe un concepto del mismo nombre/mes/año.
  const createSinGoceHoursConcept = async (request, emp) => {
    if (!emp || !emp.base_salary) return;
    const dayStr = extractDateStr(request.start_date) || request.start_date;
    const [y, m] = dayStr.split("-").map(Number);
    const hoursRequested = Number(request.hours_requested || 0);
    if (hoursRequested <= 0) return;

    // Evitar duplicado: si ya existe un concepto de permiso sin goce (horas) para
    // este empleado/mes/año, no crear otro.
    const existing = await base44.entities.PayrollConcept.filter({
      employee_id: request.employee_id,
      month: m,
      year: y,
    });
    const alreadyExists = (existing || []).some(
      c => c.concept_name === "Permiso sin goce (horas)"
    );
    if (alreadyExists) return;

    const hourlyRate = (emp.base_salary / 30) / 8;
    const discountAmount = Math.round(hourlyRate * hoursRequested * 100) / 100;

    await base44.entities.PayrollConcept.create({
      employee_id: request.employee_id,
      concept_type: "Descuento",
      concept_category: "Descuentos Varios",
      concept_name: "Permiso sin goce (horas)",
      amount: discountAmount,
      is_dynamic: false,
      month: m,
      year: y,
      is_recurring: false,
      is_applied: false,
      applies_to_payroll_types: ["Mensual", "Adicional", "SNP"],
      notes: `Descuento por ${hoursRequested} horas de permiso sin goce (${format(parseDateLima(request.start_date), "dd/MM/yyyy")})`,
    });
  };

  const updateRequestMutation = useMutation({
    mutationFn: async ({ id, data, request }) => {
      const updatedRequest = await base44.entities.VacationRequest.update(id, data);
      
      if (data.status === "Aprobada") {
        // Actualizar balance de vacaciones si es solicitud de vacaciones
        if (request.request_type === "Vacaciones") {
          const balances = await base44.entities.VacationBalance.filter({
            employee_id: request.employee_id,
            is_active: true
          });
          
          if (balances.length > 0) {
            const balance = balances[0];
            await base44.entities.VacationBalance.update(balance.id, {
              days_taken: (balance.days_taken || 0) + request.business_days,
              days_pending: (balance.total_entitled_days || 0) - ((balance.days_taken || 0) + request.business_days)
            });
          }
        }
        
        // Permiso sin goce: descuento monetario SOLO para permisos por horas.
        // Los de día completo se descuentan restando días trabajados en nómina
        // (prorrateo de remuneración base), sin concepto de descuento.
        if (request.request_type === "Permiso sin goce" && request.is_full_day === false) {
          const emp = employees.find(e => e.id === request.employee_id);
          await createSinGoceHoursConcept(request, emp);
        }

        // Crear/sobreescribir registros de asistencia para TODOS los días del período
        await createAttendanceRecordsForLeave(request);
      }
      
      return updatedRequest;
    },
    onSuccess: () => {
      queryClient.invalidateQueries(["allVacationRequests"]);
      queryClient.invalidateQueries(["vacationBalances"]);
      queryClient.invalidateQueries(["todayAttendance"]);
      queryClient.invalidateQueries(["allAttendanceRecords"]);
      toast.success("Solicitud aprobada y asistencia registrada correctamente");
      setSelectedRequest(null);
      setReviewForm({ action: "", comments: "" });
    },
    onError: (error) => {
      toast.error("Error al actualizar la solicitud");
      console.error(error);
    },
  });

  const handleReview = (action) => {
    if (!selectedRequest) return;

    // Validar comentario solo para rechazo
    if (action === "reject" && !reviewForm.comments.trim()) {
      toast.error("El motivo del rechazo es obligatorio");
      return;
    }

    const updateData = {
      status: action === "approve" ? "Aprobada" : "Rechazada",
      approved_by: `${employee.first_name} ${employee.last_name}`,
      approved_date: format(new Date(), "yyyy-MM-dd"),
      rejection_reason: action === "reject" ? reviewForm.comments : null,
      comments: reviewForm.comments || null,
    };

    updateRequestMutation.mutate({
      id: selectedRequest.id,
      data: updateData,
      request: selectedRequest,
    });
  };

  const getStatusConfig = (status) => {
    const configs = {
      "Pendiente": { color: "bg-yellow-100 text-yellow-700 border-yellow-200", icon: Clock },
      "Aprobada": { color: "bg-green-100 text-green-700 border-green-200", icon: CheckCircle },
      "Rechazada": { color: "bg-red-100 text-red-700 border-red-200", icon: XCircle },
      "Cancelada": { color: "bg-slate-100 text-slate-700 border-slate-200", icon: AlertCircle },
    };
    return configs[status] || configs["Pendiente"];
  };

  const getEmployeeName = (employeeId) => {
    const emp = employees.find(e => e.id === employeeId);
    return emp ? `${emp.first_name} ${emp.last_name}` : "Desconocido";
  };

  const filteredRequests = allRequests.filter(request => {
    const matchesStatus = filterStatus === "all" || request.status === filterStatus;
    const employeeName = getEmployeeName(request.employee_id).toLowerCase();
    const matchesSearch = employeeName.includes(searchTerm.toLowerCase());
    return matchesStatus && matchesSearch;
  });

  const stats = {
    pending: allRequests.filter(r => r.status === "Pendiente").length,
    approved: allRequests.filter(r => r.status === "Aprobada").length,
    rejected: allRequests.filter(r => r.status === "Rechazada").length,
  };

  if (!employee || isLoading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <Card><CardContent className="p-8 flex items-center gap-3"><div className="w-6 h-6 border-2 border-indigo-600 border-t-transparent rounded-full animate-spin" /><p>Cargando...</p></CardContent></Card>
      </div>
    );
  }

  return (
    <PermissionGuard employee={employee} requiredAnyPermissions={["vacations.approve", "vacations.manage", "system.admin"]}>
      <div className="min-h-screen bg-gradient-to-br from-slate-50 via-white to-slate-50">
      <div className="max-w-7xl mx-auto px-6 py-8">
        {/* Header */}
        <div className="mb-8">
          <h1 className="text-4xl font-bold text-slate-900 mb-2">
            Aprobación de Vacaciones
          </h1>
          <p className="text-slate-600 text-lg">
            Gestiona las solicitudes de tu equipo
          </p>
        </div>

        {/* Stats Cards */}
        <div className="flex flex-wrap gap-4 mb-6">
          <div className="flex items-center gap-3 px-4 py-2.5 bg-white rounded-lg border border-slate-200 shadow-sm">
            <Clock className="w-5 h-5 text-yellow-600" />
            <div className="flex items-baseline gap-2">
              <span className="text-xl font-bold text-slate-900">{stats.pending}</span>
              <span className="text-sm text-slate-600">Pendientes de revisión</span>
            </div>
          </div>
          <div className="flex items-center gap-3 px-4 py-2.5 bg-white rounded-lg border border-slate-200 shadow-sm">
            <CheckCircle className="w-5 h-5 text-green-600" />
            <div className="flex items-baseline gap-2">
              <span className="text-xl font-bold text-slate-900">{stats.approved}</span>
              <span className="text-sm text-slate-600">Aprobadas</span>
            </div>
          </div>
          <div className="flex items-center gap-3 px-4 py-2.5 bg-white rounded-lg border border-slate-200 shadow-sm">
            <XCircle className="w-5 h-5 text-red-600" />
            <div className="flex items-baseline gap-2">
              <span className="text-xl font-bold text-slate-900">{stats.rejected}</span>
              <span className="text-sm text-slate-600">Rechazadas</span>
            </div>
          </div>
        </div>

        {/* Filters */}
        <Card className="border-0 shadow-lg mb-8">
          <CardContent className="p-6">
            <div className="flex flex-wrap gap-4">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400" />
                <Input
                  placeholder="Buscar por empleado..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="pl-10"
                />
              </div>
              
              <div className="flex gap-2">
                {["all", "Pendiente", "Aprobada", "Rechazada"].map((status) => (
                  <Button
                    key={status}
                    variant={filterStatus === status ? "default" : "outline"}
                    onClick={() => setFilterStatus(status)}
                    className={filterStatus === status ? "bg-indigo-600" : ""}
                  >
                    {status === "all" ? "Todas" : status}
                  </Button>
                ))}
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Requests List */}
        {isLoading ? (
          <div className="flex items-center justify-center py-12">
            <div className="w-12 h-12 border-4 border-indigo-600 border-t-transparent rounded-full animate-spin" />
          </div>
        ) : filteredRequests.length === 0 ? (
          <Card className="border-0 shadow-lg">
            <CardContent className="p-12 text-center">
              <FileText className="w-16 h-16 text-slate-300 mx-auto mb-4" />
              <p className="text-slate-600 text-lg">No se encontraron solicitudes</p>
            </CardContent>
          </Card>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {filteredRequests.map((request) => {
              const StatusIcon = getStatusConfig(request.status).icon;
              const empName = getEmployeeName(request.employee_id);
              
              return (
                <Card 
                  key={request.id}
                  className="border-0 shadow-lg hover:shadow-xl transition-all"
                >
                  <CardHeader className="border-b bg-slate-50/50">
                    <div className="flex items-start justify-between">
                      <div>
                        <div className="flex items-center gap-2 mb-2">
                          <User className="w-4 h-4 text-slate-500" />
                          <h3 className="font-bold text-slate-900">{empName}</h3>
                        </div>
                        <Badge className={getStatusConfig(request.status).color}>
                          <StatusIcon className="w-3 h-3 mr-1" />
                          {request.status}
                        </Badge>
                      </div>
                      <div className="p-3 bg-indigo-100 rounded-xl">
                        <Calendar className="w-5 h-5 text-indigo-600" />
                      </div>
                    </div>
                  </CardHeader>
                  <CardContent className="p-6">
                    <div className="space-y-4">
                      <div>
                        <span className="text-sm text-slate-600">Tipo:</span>
                        <p className="font-semibold text-slate-900">{request.request_type}</p>
                      </div>

                      <div className="grid grid-cols-2 gap-4">
                        <div>
                          <span className="text-sm text-slate-600">Desde:</span>
                          <p className="font-semibold text-slate-900">
                            {format(parseDateLima(request.start_date), "dd MMM yyyy", { locale: es })}
                          </p>
                        </div>
                        <div>
                          <span className="text-sm text-slate-600">Hasta:</span>
                          <p className="font-semibold text-slate-900">
                            {format(parseDateLima(request.end_date), "dd MMM yyyy", { locale: es })}
                          </p>
                        </div>
                      </div>

                      <div>
                        <span className="text-sm text-slate-600">Duración:</span>
                        <p className="font-semibold text-slate-900">
                          {request.total_days} días ({request.business_days} hábiles)
                        </p>
                      </div>

                      {request.reason && (
                        <div>
                          <span className="text-sm text-slate-600">Motivo:</span>
                          <p className="text-slate-900 text-sm mt-1">{request.reason}</p>
                        </div>
                      )}

                      {request.supporting_document_url && (
                        <a 
                          href={request.supporting_document_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-sm text-indigo-600 hover:underline"
                        >
                          📎 Ver documento adjunto
                        </a>
                      )}

                      {request.status === "Aprobada" && (
                        <div className="p-3 bg-green-50 border border-green-200 rounded-lg text-sm">
                          <strong>Aprobado por:</strong> {request.approved_by}
                          <br />
                          <strong>Fecha:</strong> {format(parseDateLima(request.approved_date), "dd MMM yyyy", { locale: es })}
                        </div>
                      )}

                      {request.status === "Rechazada" && request.rejection_reason && (
                        <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-sm">
                          <strong>Motivo de rechazo:</strong> {request.rejection_reason}
                        </div>
                      )}

                      {request.status === "Pendiente" && (
                        <div className="flex gap-3 pt-4 border-t">
                          <Button
                            variant="outline"
                            className="flex-1 text-red-600 hover:bg-red-50"
                            onClick={() => {
                              setSelectedRequest(request);
                              setReviewAction("reject");
                            }}
                          >
                            <XCircle className="w-4 h-4 mr-2" />
                            Rechazar
                          </Button>
                          <Button
                            className="flex-1 bg-green-600 hover:bg-green-700"
                            onClick={() => {
                              setSelectedRequest(request);
                              setReviewAction("approve");
                            }}
                          >
                            <CheckCircle className="w-4 h-4 mr-2" />
                            Aprobar
                          </Button>
                        </div>
                      )}
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}

        {/* Review Modal */}
        {selectedRequest && (
          <div 
            className="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center z-50 p-6"
            onClick={() => {
              setSelectedRequest(null);
              setReviewAction(null);
              setReviewForm({ action: "", comments: "" });
            }}
          >
            <Card 
              className="max-w-lg w-full"
              onClick={(e) => e.stopPropagation()}
            >
              <CardHeader className={`border-b ${reviewAction === "approve" ? "bg-green-50" : "bg-red-50"}`}>
                <div className="flex items-center justify-between">
                  <CardTitle className="text-xl font-bold">
                    {reviewAction === "approve" ? "Aprobar Solicitud" : "Rechazar Solicitud"}
                  </CardTitle>
                  <Button 
                    variant="ghost" 
                    size="icon"
                    onClick={() => {
                      setSelectedRequest(null);
                      setReviewAction(null);
                      setReviewForm({ action: "", comments: "" });
                    }}
                  >
                    ✕
                  </Button>
                </div>
              </CardHeader>
              <CardContent className="p-6">
                <div className="space-y-6">
                  <div className="p-4 bg-slate-50 rounded-lg">
                    <p className="text-sm text-slate-600 mb-1">
                      <strong>Empleado:</strong> {getEmployeeName(selectedRequest.employee_id)}
                    </p>
                    <p className="text-sm text-slate-600 mb-1">
                      <strong>Tipo:</strong> {selectedRequest.request_type}
                    </p>
                    <p className="text-sm text-slate-600 mb-1">
                      <strong>Periodo:</strong> {format(parseDateLima(selectedRequest.start_date), "dd MMM", { locale: es })} - {format(parseDateLima(selectedRequest.end_date), "dd MMM yyyy", { locale: es })}
                    </p>
                    <p className="text-sm text-slate-600">
                      <strong>Días:</strong> {selectedRequest.total_days} días ({selectedRequest.business_days} hábiles)
                    </p>
                  </div>

                  <div>
                    <label className="block text-sm font-semibold text-slate-900 mb-2">
                      {reviewAction === "approve" ? "Comentario (Opcional)" : "Motivo del rechazo *"}
                    </label>
                    <Textarea
                      value={reviewForm.comments}
                      onChange={(e) => setReviewForm({ ...reviewForm, comments: e.target.value })}
                      placeholder={
                        reviewAction === "approve" 
                          ? "Ej: Aprobado. Que disfrute sus vacaciones..." 
                          : "Explica por qué se rechaza esta solicitud..."
                      }
                      rows={4}
                    />
                  </div>

                  <div className="flex gap-3">
                    <Button
                      variant="outline"
                      className="flex-1"
                      onClick={() => {
                        setSelectedRequest(null);
                        setReviewAction(null);
                        setReviewForm({ action: "", comments: "" });
                      }}
                    >
                      Cancelar
                    </Button>
                    <Button
                      className={`flex-1 ${reviewAction === "approve" ? "bg-green-600 hover:bg-green-700" : "bg-red-600 hover:bg-red-700"}`}
                      onClick={() => handleReview(reviewAction)}
                      disabled={updateRequestMutation.isPending || (reviewAction === "reject" && !reviewForm.comments.trim())}
                    >
                      {updateRequestMutation.isPending 
                        ? (reviewAction === "approve" ? "Aprobando..." : "Rechazando...") 
                        : (reviewAction === "approve" ? "Confirmar Aprobación" : "Confirmar Rechazo")}
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>
        )}
      </div>
    </div>
    </PermissionGuard>
  );
}