import { ApiError } from '../transport';

/** Field lists mirror fleet/api/serializers.py. `?` marks optional. Unknown fields are rejected, as in the backend. */
export const SCHEMAS: Record<string, string> = {
  Register: 'email full_name password', Login: 'email password', Refresh: 'refresh', Profile: 'full_name',
  PasswordChange: 'current_password new_password', UserCreate: 'email full_name password role is_active',
  UserUpdate: 'full_name? role? is_active?',
  Vehicle: 'registration_number vehicle_type make model year capacity_kg odometer_km acquisition_date acquisition_cost',
  VehicleUpdate: 'registration_number? vehicle_type? make? model? capacity_kg? odometer_km?', VehicleStatus: 'status reason',
  Driver: 'user_id? employee_code full_name phone license_number license_class license_expiry employment_status?',
  DriverUpdate: 'user_id? employee_code? full_name? phone? license_number? license_class? license_expiry? employment_status?',
  Trip: 'reference origin destination planned_start planned_end planned_distance_km vehicle_id? driver_id?',
  TripUpdate: 'origin? destination? planned_start? planned_end? planned_distance_km? vehicle_id? driver_id?',
  Note: 'note?', Reason: 'reason', Delay: 'note revised_eta', Complete: 'end_odometer_km note?',
  Delivery: 'trip_id reference recipient_name recipient_contact address quantity weight_kg',
  Outcome: 'outcome delivered_quantity? reason? proof?', Redeliver: 'trip_id reference',
  Schedule: 'vehicle_id name interval_days? interval_km? next_due_date? next_due_km?',
  ScheduleUpdate: 'next_due_date? next_due_km? is_active?',
  WorkOrder: 'vehicle_id kind description scheduled_for schedule_id? defect_ids?', WorkOrderComplete: 'cost service_notes',
  Defect: 'vehicle_id severity description',
  Fuel: 'vehicle_id trip_id? filled_at litres total_cost odometer_km is_full_tank station receipt_reference',
  Expense: 'trip_id category amount description incurred_at',
  Incident: 'kind severity description occurred_at vehicle_id? driver_id? trip_id?', IncidentStatus: 'status resolution?',
  Action: 'description assignee_id due_date', ActionComplete: 'note',
};

export function validate(name: string, body: Record<string, unknown>, partial: boolean) {
  const spec = SCHEMAS[name]!.split(' ').map((f) => ({ name: f.replace('?', ''), optional: f.endsWith('?') }));
  const errors: Record<string, string[]> = {};
  for (const key of Object.keys(body)) if (!spec.some((f) => f.name === key)) errors[key] = ['Unknown field.'];
  for (const field of spec) {
    const value = body[field.name];
    const mayBeBlank = field.name === 'note' && field.optional;
    if (value === undefined) { if (!field.optional && !partial) errors[field.name] = ['This field is required.']; }
    else if (value === '' && !mayBeBlank) errors[field.name] = ['This field may not be blank.'];
    else if (value === null && !['user_id', 'vehicle_id', 'driver_id', 'trip_id', 'schedule_id'].includes(field.name)) errors[field.name] = ['This field may not be null.'];
  }
  if (Object.keys(errors).length) throw new ApiError(400, 'validation_error', 'Invalid input.', errors);
}
