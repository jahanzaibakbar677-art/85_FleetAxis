/** Shapes follow HANDOFF.md. Decimals arrive as strings; rates are null when there is no data. */
export type Decimal = string;
export type Role = 'administrator' | 'fleet_manager' | 'dispatcher' | 'driver' | 'maintenance_manager' | 'operations_analyst';

export interface User { id: number; email: string; full_name: string; role: Role; is_active: boolean; created_at: string }
export interface Me extends User { permissions: string[] }
export interface TokenPair { access: string; refresh: string; token_type: string; expires_in: number; user: User }
export interface Page<T> { count: number; page: number; page_size: number; results: T[] }

export interface Vehicle {
  id: number; registration_number: string; vehicle_type: string; make: string; model: string; year: number;
  capacity_kg: Decimal; odometer_km: Decimal; acquisition_date: string; acquisition_cost: Decimal; status: string; created_at: string;
}
export interface StatusHistory { id: number; vehicle_id: number; from_status: string | null; to_status: string; reason: string; changed_by_id: number | null; changed_at: string }
export interface Efficiency { vehicle_id: number; measured_distance_km: Decimal; measured_litres: Decimal; litres_per_100km: Decimal | null; km_per_litre: Decimal | null; fuel_cost_per_km: Decimal | null }

export interface Driver {
  id: number; user_id: number | null; employee_code: string; full_name: string; phone: string; license_number: string;
  license_class: string; license_expiry: string; employment_status: string; created_at: string;
  license_state: string; availability: string; active_trip_id: number | null;
}

export interface Trip {
  id: number; reference: string; origin: string; destination: string; planned_start: string; planned_end: string;
  planned_distance_km: Decimal; vehicle_id: number | null; driver_id: number | null; status: string;
  actual_start: string | null; actual_end: string | null; start_odometer_km: Decimal | null; end_odometer_km: Decimal | null;
  revised_eta: string | null; was_delayed: boolean; cancellation_reason: string | null; created_by_id: number; created_at: string;
}
export interface HistoryEvent { id: number; from_status: string | null; to_status: string; note: string; actor_id: number; created_at: string }
export interface TripDetail extends Trip { load_kg: Decimal; deliveries: Delivery[]; history: HistoryEvent[] }
export interface Blocker { code: string; message: string }
export interface Readiness { trip_id: number; status: string; applicable: boolean; ready: boolean; blockers: Blocker[] }
export interface AssignmentOptions {
  vehicles: { id: number; registration_number: string; eligible: boolean; blockers: Blocker[] }[];
  drivers: { id: number; full_name: string; eligible: boolean; blockers: Blocker[] }[];
}
export interface TripCosts { trip_id: number; fuel_cost: Decimal; expense_cost: Decimal; expenses_by_category: Record<string, Decimal>; total_cost: Decimal; distance_km: Decimal | null; cost_per_km: Decimal | null }

export interface Delivery {
  id: number; redelivery_of_id: number | null; reference: string; recipient_name: string; recipient_contact: string; address: string;
  quantity: number; weight_kg: Decimal; trip_id: number; status: string; delivered_quantity: number; is_delayed: boolean;
  outcome_reason: string | null; delivered_at: string | null; created_at: string;
}
export interface Proof { id: number; received_by: string; method: string; file_reference: string; note: string; recorded_by_id: number; recorded_at: string }
export interface DeliveryDetail extends Delivery { proof: Proof | null; history: HistoryEvent[] }

export interface Schedule { id: number; vehicle_id: number; name: string; interval_days: number | null; interval_km: number | null; next_due_date: string | null; next_due_km: Decimal | null; is_active: boolean; is_overdue: boolean; overdue_reasons: string[] }
export interface WorkOrder { id: number; vehicle_id: number; schedule_id: number | null; kind: string; description: string; status: string; scheduled_for: string; started_at: string | null; completed_at: string | null; cost: Decimal | null; service_notes: string | null; created_by_id: number; created_at: string }
export interface Defect { id: number; vehicle_id: number; reported_by_id: number; severity: string; description: string; status: string; work_order_id: number | null; created_at: string; resolved_at: string | null }
export interface FuelRecord { id: number; vehicle_id: number; trip_id: number | null; driver_id: number | null; filled_at: string; litres: Decimal; total_cost: Decimal; odometer_km: Decimal; is_full_tank: boolean; station: string; receipt_reference: string }
export interface Expense { id: number; trip_id: number; category: string; amount: Decimal; description: string; incurred_at: string }
export interface IncidentAction { id: number; incident_id: number; description: string; assignee_id: number; due_date: string; status: string; completion_note: string | null; completed_at: string | null }
export interface Incident { id: number; reference: string; kind: string; severity: string; description: string; vehicle_id: number | null; driver_id: number | null; trip_id: number | null; status: string; occurred_at: string; resolution: string | null; resolved_at: string | null; reported_by_id: number; created_at: string }
export interface IncidentDetail extends Incident { actions: IncidentAction[] }
export interface Alert { id: number; kind: string; severity: string; entity_type: string; entity_id: number; message: string; status: string; acknowledged_by_id: number | null; created_at: string; resolved_at: string | null }
export interface Assignee { id: number; full_name: string; role: Role }

export interface Dashboard {
  vehicles_total: number; vehicle_status_counts: Record<string, number>; active_trips: number; scheduled_trips: number;
  delayed_trips: number; pending_deliveries: number; open_incidents: number; open_work_orders: number; open_alerts: number;
}
