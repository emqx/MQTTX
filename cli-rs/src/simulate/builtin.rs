//! Built-ins keep identity and evolving readings local to a single device.
use super::Description;
use fastrand::Rng;
use serde_json::{json, Map, Value};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

pub(super) fn catalog() -> Vec<Description> {
    [
        (
            "weather",
            "Weather station readings and air quality",
            json!({"min":-20,"max":40}),
        ),
        (
            "smart_home",
            "Home sensors in four rooms",
            json!({"min":18,"max":26}),
        ),
        (
            "tesla",
            "Vehicle position, battery and charging data",
            json!({"maxSpeed":120}),
        ),
        (
            "IEM",
            "Industrial Energy Monitoring",
            json!({"minLoad":0.6,"maxLoad":1.0}),
        ),
    ]
    .into_iter()
    .map(|(name, description, defaults)| Description {
        name: name.into(),
        description: description.into(),
        defaults,
    })
    .collect()
}

#[derive(Clone, Copy)]
pub(super) enum Kind {
    Weather(f64, f64),
    Home(f64, f64),
    Car(f64),
    Factory(f64, f64),
}

pub(super) fn configure(
    name: &str,
    params: Map<String, Value>,
) -> Result<(Description, Kind), String> {
    let info = catalog()
        .into_iter()
        .find(|s| s.name == name)
        .ok_or_else(|| format!("Unknown scenario {name:?}. Run mqttx ls --scenarios."))?;
    for key in params.keys() {
        if info.defaults.get(key).is_none() {
            return Err(format!("Unknown {name} parameter {key:?}. See --describe."));
        }
    }
    let number = |key: &str| {
        params
            .get(key)
            .unwrap_or(&info.defaults[key])
            .as_f64()
            .filter(|v| v.is_finite())
            .ok_or_else(|| format!("Expected a finite number for {key}"))
    };
    let kind = match name {
        "weather" | "smart_home" => {
            let (min, max) = (number("min")?, number("max")?);
            if min > max || min < -273.15 || max > 1000.0 {
                return Err("Expected -273.15 <= min <= max <= 1000".into());
            }
            if name == "weather" {
                Kind::Weather(min, max)
            } else {
                Kind::Home(min, max)
            }
        }
        "tesla" => {
            let max = number("maxSpeed")?;
            if !(0.0..=300.0).contains(&max) {
                return Err("Expected maxSpeed in 0..300".into());
            }
            Kind::Car(max)
        }
        "IEM" => {
            let (low, high) = (number("minLoad")?, number("maxLoad")?);
            if low < 0. || low > high || high > 1. {
                return Err("Expected 0 <= minLoad <= maxLoad <= 1".into());
            }
            Kind::Factory(low, high)
        }
        _ => unreachable!(),
    };
    Ok((info, kind))
}

fn uuid(r: &mut Rng) -> String {
    format!(
        "{:08x}-{:04x}-4{:03x}-{:04x}-{:012x}",
        r.u32(..),
        r.u16(..),
        r.u16(0..4096),
        r.u16(0x8000..0xc000),
        r.u64(0..1 << 48)
    )
}

fn name(r: &mut Rng) -> &'static str {
    r.choice(
        [
            "Alex", "Morgan", "Sam", "Chris", "Robin", "Casey", "Taylor", "Avery",
        ]
        .iter(),
    )
    .unwrap()
}

fn round(n: f64) -> f64 {
    (n * 100.).round() / 100.
}

fn sample(r: &mut Rng, low: f64, high: f64) -> f64 {
    low + r.f64() * (high - low)
}

pub(super) struct State {
    identity: Value,
    sensor: Sensor,
}

enum Sensor {
    Weather {
        min: f64,
        max: f64,
        temperature: f64,
    },
    Home {
        min: f64,
        max: f64,
        temperatures: [f64; 4],
    },
    Car(Car),
    Factory {
        min: f64,
        max: f64,
    },
}

struct Car {
    max_speed: f64,
    speed: f64,
    odometer: f64,
    battery: f64,
    latitude: f64,
    charging: bool,
    last_sample: Option<i64>,
    since: String,
}

impl Kind {
    pub fn create(self, r: &mut Rng) -> State {
        match self {
            Self::Weather(min, max) => {
                let cities = [
                    ("Seattle", "Washington", 47.61, -122.33),
                    ("Miami", "Florida", 25.76, -80.19),
                    ("Austin", "Texas", 30.27, -97.74),
                    ("Boston", "Massachusetts", 42.36, -71.06),
                ];
                let (city, region, lat, lon) = cities[r.usize(0..cities.len())];
                State {
                    identity: json!({
                        "station_id": uuid(r), "city": city, "region": region,
                        "latitude": lat, "longitude": lon
                    }),
                    sensor: Sensor::Weather {
                        min,
                        max,
                        temperature: sample(r, min, max),
                    },
                }
            }
            Self::Home(min, max) => State {
                identity: json!({
                    "home_id": uuid(r), "owner_name": format!("{} Lee",name(r)),
                    "address": format!("{} Oak Street", r.u16(1..9999))
                }),
                sensor: Sensor::Home {
                    min,
                    max,
                    temperatures: std::array::from_fn(|_| sample(r, min, max)),
                },
            },
            Self::Car(max_speed) => {
                let model = ["S", "3", "X", "Y"][r.usize(0..4)];
                let color = ["White", "Black", "Blue", "Red"][r.usize(0..4)];
                State {
                    identity: json!({
                        "car_id": format!("5YJ{model}E1EA{}MF{:06}",r.u8(0..10),r.u32(0..1000000)),
                        "display_name": format!("{}'s Tesla",name(r)), "model": model,
                        "trim_badging": "Long Range", "exterior_color": color, "wheel_type": "Aero",
                        "spoiler_type": "None", "geofence": "San Jose", "longitude": -121.89
                    }),
                    sensor: Sensor::Car(Car {
                        max_speed,
                        speed: sample(r, 0., max_speed),
                        odometer: sample(r, 100., 80000.),
                        battery: sample(r, 20., 80.),
                        latitude: 37.33,
                        last_sample: None,
                        charging: false,
                        since: String::new(),
                    }),
                }
            }
            Self::Factory(min, max) => {
                let id = format!("{:08}", r.u32(0..100000000));
                State {
                    identity: json!({"factory_id": id, "factory": format!("Plant {id}")}),
                    sensor: Sensor::Factory { min, max },
                }
            }
        }
    }
}

impl State {
    pub fn generate(
        &mut self,
        r: &mut Rng,
        time: OffsetDateTime,
        now: i64,
    ) -> Result<Value, String> {
        let mut data = self.identity.clone();
        match &mut self.sensor {
            Sensor::Weather {
                min,
                max,
                temperature,
            } => {
                *temperature = (*temperature + sample(r, -0.5, 0.5)).clamp(*min, *max);
                data["current"] = weather(r, *temperature, time, now)?;
                return Ok(data);
            }
            Sensor::Home {
                min,
                max,
                temperatures,
            } => {
                let types = ["living room", "bedroom", "kitchen", "bathroom"];
                let rooms = temperatures.iter_mut().zip(types).map(|(reading, room)| {
                    *reading = (*reading + sample(r, -0.2, 0.2)).clamp(*min, *max);
                    room_data(r, room, *reading, time.hour())
                });
                data["rooms"] = Value::Array(rooms.collect());
            }
            Sensor::Car(car) => car.update(r, time, now, &mut data)?,
            Sensor::Factory { min, max } => data["values"] = energy(r, *min, *max),
        }
        data["timestamp"] = json!(now);
        Ok(data)
    }
}

fn weather(r: &mut Rng, temp: f64, time: OffsetDateTime, now: i64) -> Result<Value, String> {
    let stamp = time.format(&Rfc3339).map_err(|e| e.to_string())?;
    let daytime = (6..=20).contains(&time.hour());
    let feels = temp + sample(r, -3., 3.);
    let wind = r.u8(0..60);
    let gust = wind + r.u8(0..30);
    let pressure = r.u16(980..1041);
    let rain = if r.u8(0..5) == 0 {
        sample(r, 0., 12.)
    } else {
        0.
    };
    let visibility = sample(r, 1., 50.);
    let degree = r.u16(0..360);
    let direction = ["N", "E", "S", "W"][usize::from((degree + 45) / 90) % 4];
    let (condition, code) = if rain > 0. {
        ("Rain", 1183)
    } else if daytime {
        ("Clear", 1000)
    } else {
        ("Cloudy", 1006)
    };
    Ok(json!({
        "last_updated_epoch": now, "last_updated": stamp,
        "temp_c": round(temp), "temp_f": round(temp*1.8+32.), "is_day": u8::from(daytime),
        "condition": {
            "text": condition, "icon": format!("https://example.org/weather/{condition}.png"), "code": code
        },
        "wind_mph": round(f64::from(wind)/1.609344), "wind_kph": wind,
        "wind_degree": degree, "wind_dir": direction,
        "pressure_mb": pressure, "pressure_in": round(f64::from(pressure)/33.8639),
        "precip_mm": round(rain), "precip_in": round(rain/25.4),
        "humidity": r.u8(20..101), "cloud": r.u8(0..101),
        "feelslike_c": round(feels), "feelslike_f": round(feels*1.8+32.),
        "vis_km": round(visibility), "vis_miles": round(visibility/1.609344),
        "uv": if daytime {r.u8(0..11)} else {0},
        "gust_mph": round(f64::from(gust)/1.609344), "gust_kph": gust,
        "air_quality": {
            "co": r.u16(0..501), "no2": round(r.f64()), "o3": r.u8(0..101),
            "so2": round(r.f64()), "pm2_5": round(r.f64()), "pm10": r.u8(0..6),
            "us-epa-index": r.u8(1..7), "gb-defra-index": r.u8(1..11)
        }
    }))
}

fn room_data(r: &mut Rng, room: &str, temp: f64, hour: u8) -> Value {
    let daytime = (7..20).contains(&hour);
    let sleeping = !(6..23).contains(&hour);
    let mut value = json!({
        "room_type": room, "temperature": round(temp), "humidity": r.u8(30..51),
        "lights_on": if daytime {r.bool()} else {!sleeping},
        "window_open": daytime && r.bool()
    });
    match room {
        "bedroom" => value["bed_occupancy"] = json!(sleeping),
        "kitchen" => {
            value["fridge_temperature"] = json!(r.u8(2..9));
            value["oven_on"] = json!(r.bool());
        }
        "bathroom" => {
            value["water_tap_running"] = json!(r.bool());
            value["bath_water_level"] = json!(r.u8(0..101));
        }
        _ => {}
    }
    value
}

impl Car {
    fn update(
        &mut self,
        r: &mut Rng,
        time: OffsetDateTime,
        now: i64,
        data: &mut Value,
    ) -> Result<(), String> {
        let stamp = time.format(&Rfc3339).map_err(|e| e.to_string())?;
        let elapsed = (now - self.last_sample.replace(now).unwrap_or(now)).max(0);
        let hours = elapsed as f64 / 3_600_000.;
        // Travel at the previous reading's speed, up to the remaining range.
        let distance = (hours * self.speed).min(self.battery * 5.);
        self.odometer += distance;
        self.latitude = (self.latitude + distance / 111.).min(90.);
        self.battery -= distance / 5.;
        let added = if self.charging {
            (hours * 14.).min(80. - self.battery)
        } else {
            0.
        };
        self.battery = (self.battery + added).clamp(0., 100.);
        let charging = if self.charging {
            self.battery < 80.
        } else {
            self.battery < 15.
        };
        if charging != self.charging || self.since.is_empty() {
            self.since.clone_from(&stamp);
            self.charging = charging;
        }
        self.speed = if charging {
            0.
        } else {
            (self.speed + sample(r, -3., 3.)).clamp(0., self.max_speed)
        };
        let range = self.battery * 5.;
        let current = if charging { 32 } else { 0 };
        let vehicle = json!({
            "state": if charging {"charging"} else {"online"}, "since": self.since, "healthy": true,
            "version": "2025.1.0", "update_available": false, "update_version": "2025.1.0",
            "latitude": self.latitude, "shift_state": if self.speed > 0. {"D"} else {"P"},
            "power": if charging {-7} else {(self.speed*0.2) as i32},
            "speed": round(self.speed), "heading": 0, "elevation": 35,
            "locked": true, "sentry_mode": false, "windows_open": false, "doors_open": false,
            "trunk_open": false, "frunk_open": false, "is_user_present": !charging,
            "is_climate_on": !charging, "is_preconditioning": false,
            "inside_temp": round(sample(r,19.,23.)), "outside_temp": round(sample(r,12.,30.)),
            "odometer": round(self.odometer)
        });
        let battery = json!({
            "est_battery_range_km": round(range*0.95), "rated_battery_range_km": round(range),
            "ideal_battery_range_km": round(range*1.05), "battery_level": self.battery.round(),
            "usable_battery_level": self.battery.round(), "plugged_in": charging,
            "charge_energy_added": round(added/2.), "charge_limit_soc": 80,
            "charge_port_door_open": charging, "charger_actual_current": current,
            "charger_power": if charging {7} else {0}, "charger_voltage": if charging {230} else {0},
            "charge_current_request": current, "charge_current_request_max": 32,
            "scheduled_charging_start_time": stamp,
            "time_to_full_charge": if charging {round((80. - self.battery)/14.)} else {0.},
            "tpms_pressure_fl": 2.9, "tpms_pressure_fr": 2.9,
            "tpms_pressure_rl": 2.8, "tpms_pressure_rr": 2.8
        });
        for fields in [vehicle, battery] {
            if let Value::Object(fields) = fields {
                data.as_object_mut().unwrap().extend(fields);
            }
        }
        Ok(())
    }
}

// The original IEM payload reports Wh for one second at the sampled load.
fn energy(r: &mut Rng, min: f64, max: f64) -> Value {
    let mut values = Map::new();
    for (machine, kw) in [
        ("air_compressor_1", 15),
        ("air_compressor_2", 20),
        ("lighting", 5),
        ("cooling_equipment", 100),
        ("heating_equipment", 200),
        ("conveyor", 50),
        ("coating_equipment", 20),
        ("inspection_equipment", 10),
        ("welding_equipment", 20),
        ("packaging_equipment", 30),
        ("cutting_equipment", 70),
    ] {
        values.insert(
            machine.into(),
            json!(round(f64::from(kw) * 1000. * sample(r, min, max) / 3600.)),
        );
    }
    Value::Object(values)
}
