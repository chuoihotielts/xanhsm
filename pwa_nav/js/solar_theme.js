/**
 * Tính góc cao Mặt trời ngoại tuyến (theo ngày/giờ & tọa độ TP.HCM) để tự động chuyển Ngày/Đêm,
 * tương đương module SunTimes.swift trong hệ sinh thái NavESP của Duy Quang.
 */

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

export function getSolarTheme(lat = 10.7769, lon = 106.7009, date = new Date()) {
  const start = new Date(date.getFullYear(), 0, 0);
  const diff = date - start + (start.getTimezoneOffset() - date.getTimezoneOffset()) * 60000;
  const dayOfYear = Math.floor(diff / 86400000);

  // Giờ UTC thập phân
  const utcHours =
    date.getUTCHours() + date.getUTCMinutes() / 60 + date.getUTCSeconds() / 3600;

  // Độ lệch xích vĩ Mặt trời (Solar declination) & phương trình thời gian (Equation of Time)
  const gamma = ((2 * Math.PI) / 365) * (dayOfYear - 1 + (utcHours - 12) / 24);
  const eqTime =
    229.18 *
    (0.000075 +
      0.001868 * Math.cos(gamma) -
      0.032077 * Math.sin(gamma) -
      0.014615 * Math.cos(2 * gamma) -
      0.040849 * Math.sin(2 * gamma));

  const decl =
    0.006918 -
    0.399912 * Math.cos(gamma) +
    0.070257 * Math.sin(gamma) -
    0.006758 * Math.cos(2 * gamma) +
    0.000907 * Math.sin(2 * gamma) -
    0.002697 * Math.cos(3 * gamma) +
    0.00148 * Math.sin(3 * gamma);

  const timeOffsetMin = eqTime + 4 * lon;
  const trueSolarTimeMin = (utcHours * 60 + timeOffsetMin + 1440) % 1440;
  const hourAngleDeg = trueSolarTimeMin / 4 - 180;

  const latRad = lat * DEG2RAD;
  const haRad = hourAngleDeg * DEG2RAD;
  const sinElev =
    Math.sin(latRad) * Math.sin(decl) +
    Math.cos(latRad) * Math.cos(decl) * Math.cos(haRad);
  const elevationDeg = Math.asin(Math.max(-1, Math.min(1, sinElev))) * RAD2DEG;

  // Ngưỡng dân dụng (-0.833°): mặt trời mọc/lặn
  const theme = elevationDeg >= -0.833 ? "day" : "night";

  // Tính gần đúng giờ mọc/lặn theo giờ địa phương (UTC+7)
  const cosHaSunrise =
    (Math.cos(90.833 * DEG2RAD) / (Math.cos(latRad) * Math.cos(decl))) -
    Math.tan(latRad) * Math.tan(decl);
  const clampedHa = Math.max(-1, Math.min(1, cosHaSunrise));
  const haDeg = Math.acos(clampedHa) * RAD2DEG;
  const tzHours = -date.getTimezoneOffset() / 60;
  const sunriseMin = 720 - 4 * (lon + haDeg) - eqTime + tzHours * 60;
  const sunsetMin = 720 - 4 * (lon - haDeg) - eqTime + tzHours * 60;

  const fmtHm = (m) => {
    const norm = ((Math.round(m) % 1440) + 1440) % 1440;
    const h = String(Math.floor(norm / 60)).padStart(2, "0");
    const min = String(norm % 60).padStart(2, "0");
    return `${h}:${min}`;
  };

  return {
    theme,
    elevationDeg: Number(elevationDeg.toFixed(1)),
    sunriseStr: fmtHm(sunriseMin),
    sunsetStr: fmtHm(sunsetMin),
  };
}
