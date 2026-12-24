package com.geogis6.mobile;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;
import android.hardware.GeomagneticField;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.location.GnssStatus;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.location.OnNmeaMessageListener;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.Locale;

@CapacitorPlugin(name = "GeoGisGnss")
public class GeoGisGnssPlugin extends Plugin {
    private static final long MIN_EMIT_INTERVAL_MS = 800L;
    private static final long MIN_ORIENTATION_INTERVAL_MS = 65L;

    private LocationManager locationManager;
    private SensorManager sensorManager;
    private Sensor rotationSensor;
    private SensorEventListener orientationListener;
    private Object gnssCallbackObj;
    private Object nmeaListenerObj;
    private LocationListener gpsKeepAliveListener;
    private boolean isListening = false;
    private long lastEmitMs = 0L;
    private long lastOrientationEmitMs = 0L;

    private Double lastPdop = null;
    private Double lastHdop = null;
    private Double lastVdop = null;
    private Double lastGgaHdop = null;
    private Integer lastFixQuality = null;
    private Double lastGeoidSeparationM = null;

    private double lastLat = 10.4806;
    private double lastLng = -66.9036;
    private double lastAlt = 0.0;
    private boolean hasLocationForDeclination = false;
    private int lastMagAccuracy = SensorManager.SENSOR_STATUS_UNRELIABLE;

    private JSObject lastSnapshot = null;
    private JSObject lastLocationSnapshot = null;
    private JSObject lastOrientationSnapshot = null;

    @PluginMethod
    public void start(PluginCall call) {
        Context ctx = getContext();
        if (ctx == null) {
            call.reject("Contexto Android no disponible");
            return;
        }

        if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_FINE_LOCATION)
                != PackageManager.PERMISSION_GRANTED) {
            JSObject denied = new JSObject();
            denied.put("started", false);
            denied.put("permissionDenied", true);
            call.resolve(denied);
            return;
        }

        startInternal(ctx);

        JSObject res = new JSObject();
        res.put("started", isListening);
        res.put("permissionDenied", false);
        call.resolve(res);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        stopInternal();
        call.resolve();
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        if (lastSnapshot != null) {
            call.resolve(lastSnapshot);
            return;
        }
        JSObject empty = new JSObject();
        empty.put("satellites", new JSArray());
        empty.put("usedCount", 0);
        empty.put("visibleCount", 0);
        empty.put("timestamp", System.currentTimeMillis());
        call.resolve(empty);
    }

    @PluginMethod
    public void getLastLocation(PluginCall call) {
        if (lastLocationSnapshot != null) {
            call.resolve(lastLocationSnapshot);
            return;
        }
        JSObject empty = new JSObject();
        empty.put("available", false);
        call.resolve(empty);
    }

    @PluginMethod
    public void getOrientation(PluginCall call) {
        if (lastOrientationSnapshot != null) {
            call.resolve(lastOrientationSnapshot);
            return;
        }
        JSObject empty = new JSObject();
        empty.put("available", false);
        call.resolve(empty);
    }

    @Override
    protected void handleOnDestroy() {
        stopInternal();
        super.handleOnDestroy();
    }

    private synchronized void startInternal(Context ctx) {
        if (isListening) return;

        Object service = ctx.getSystemService(Context.LOCATION_SERVICE);
        if (service instanceof LocationManager) {
            locationManager = (LocationManager) service;

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                GnssStatus.Callback cb = new GnssStatus.Callback() {
                    @Override
                    public void onSatelliteStatusChanged(GnssStatus status) {
                        long now = System.currentTimeMillis();
                        if (now - lastEmitMs < MIN_EMIT_INTERVAL_MS && lastSnapshot != null) {
                            return;
                        }
                        lastEmitMs = now;
                        JSObject payload = buildPayloadFromStatus(status, now);
                        lastSnapshot = payload;
                        notifyListeners("gnssStatus", payload);
                    }
                };
                gnssCallbackObj = cb;

                OnNmeaMessageListener nmeaListener = (message, timestamp) -> parseNmeaSentence(message);
                nmeaListenerObj = nmeaListener;

                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                        locationManager.registerGnssStatusCallback(
                            ContextCompat.getMainExecutor(ctx),
                            cb
                        );
                        locationManager.addNmeaListener(
                            ContextCompat.getMainExecutor(ctx),
                            nmeaListener
                        );
                    } else {
                        Handler mainHandler = new Handler(Looper.getMainLooper());
                        locationManager.registerGnssStatusCallback(cb, mainHandler);
                        locationManager.addNmeaListener(nmeaListener, mainHandler);
                    }
                } catch (SecurityException | IllegalArgumentException ignored) {
                }
            }

            gpsKeepAliveListener = new LocationListener() {
                @Override
                public void onLocationChanged(Location location) {
                    if (location == null) return;
                    JSObject locPayload = buildLocationPayload(location);
                    lastLocationSnapshot = locPayload;
                    notifyListeners("gnssLocation", locPayload);
                }

                @Override
                public void onStatusChanged(String provider, int status, Bundle extras) {}

                @Override
                public void onProviderEnabled(String provider) {}

                @Override
                public void onProviderDisabled(String provider) {}
            };

            try {
                if (locationManager.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
                    locationManager.requestLocationUpdates(
                        LocationManager.GPS_PROVIDER,
                        1000L,
                        0f,
                        gpsKeepAliveListener,
                        Looper.getMainLooper()
                    );
                    Location lastKnown = locationManager.getLastKnownLocation(LocationManager.GPS_PROVIDER);
                    if (lastKnown != null) {
                        long ageMs = Math.abs(System.currentTimeMillis() - lastKnown.getTime());
                        if (ageMs <= 15000L) {
                            JSObject locPayload = buildLocationPayload(lastKnown);
                            lastLocationSnapshot = locPayload;
                            notifyListeners("gnssLocation", locPayload);
                        } else {
                            lastLat = lastKnown.getLatitude();
                            lastLng = lastKnown.getLongitude();
                            lastAlt = lastKnown.hasAltitude() ? lastKnown.getAltitude() : 0.0;
                            hasLocationForDeclination = true;
                        }
                    }
                }
            } catch (SecurityException | IllegalArgumentException ignored) {
            }
        }

        // Hardware-fused 3D orientation (TYPE_ROTATION_VECTOR -> fallback TYPE_GEOMAGNETIC_ROTATION_VECTOR)
        Object sensorService = ctx.getSystemService(Context.SENSOR_SERVICE);
        if (sensorService instanceof SensorManager) {
            sensorManager = (SensorManager) sensorService;
            rotationSensor = sensorManager.getDefaultSensor(Sensor.TYPE_ROTATION_VECTOR);
            if (rotationSensor == null) {
                rotationSensor = sensorManager.getDefaultSensor(Sensor.TYPE_GEOMAGNETIC_ROTATION_VECTOR);
            }
            if (rotationSensor != null) {
                orientationListener = new SensorEventListener() {
                    private final float[] rotMatrix = new float[9];

                    @Override
                    public void onSensorChanged(SensorEvent event) {
                        if (event == null || event.values == null || event.values.length < 3) return;
                        long now = System.currentTimeMillis();
                        if (now - lastOrientationEmitMs < MIN_ORIENTATION_INTERVAL_MS && lastOrientationSnapshot != null) {
                            return;
                        }
                        lastOrientationEmitMs = now;

                        SensorManager.getRotationMatrixFromVector(rotMatrix, event.values);
                        JSObject orientPayload = buildOrientationPayload(rotMatrix, now);
                        lastOrientationSnapshot = orientPayload;
                        notifyListeners("compassOrientation", orientPayload);
                    }

                    @Override
                    public void onAccuracyChanged(Sensor sensor, int accuracy) {
                        lastMagAccuracy = accuracy;
                    }
                };

                try {
                    sensorManager.registerListener(
                        orientationListener,
                        rotationSensor,
                        SensorManager.SENSOR_DELAY_UI,
                        new Handler(Looper.getMainLooper())
                    );
                } catch (Exception ignored) {
                    orientationListener = null;
                }
            }
        }

        isListening = true;
    }

    private synchronized void stopInternal() {
        if (!isListening) {
            return;
        }

        if (locationManager != null) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                if (gnssCallbackObj instanceof GnssStatus.Callback) {
                    try {
                        locationManager.unregisterGnssStatusCallback((GnssStatus.Callback) gnssCallbackObj);
                    } catch (Exception ignored) {
                    }
                }
                if (nmeaListenerObj instanceof OnNmeaMessageListener) {
                    try {
                        locationManager.removeNmeaListener((OnNmeaMessageListener) nmeaListenerObj);
                    } catch (Exception ignored) {
                    }
                }
            }

            if (gpsKeepAliveListener != null) {
                try {
                    locationManager.removeUpdates(gpsKeepAliveListener);
                } catch (Exception ignored) {
                }
            }
        }

        if (sensorManager != null && orientationListener != null) {
            try {
                sensorManager.unregisterListener(orientationListener);
            } catch (Exception ignored) {
            }
        }

        gnssCallbackObj = null;
        nmeaListenerObj = null;
        gpsKeepAliveListener = null;
        orientationListener = null;
        rotationSensor = null;
        isListening = false;
    }

    private JSObject buildLocationPayload(Location location) {
        double lat = location.getLatitude();
        double lng = location.getLongitude();
        double alt = location.hasAltitude() ? location.getAltitude() : 0.0;
        lastLat = lat;
        lastLng = lng;
        lastAlt = alt;
        hasLocationForDeclination = true;

        long ts = location.getTime() > 0L ? location.getTime() : System.currentTimeMillis();
        boolean isMock = false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            isMock = location.isMock();
        } else {
            isMock = location.isFromMockProvider();
        }

        JSObject payload = new JSObject();
        payload.put("available", true);
        payload.put("lat", lat);
        payload.put("lng", lng);
        payload.put("alt", alt);
        payload.put("accuracy", location.hasAccuracy() ? (double) location.getAccuracy() : 3.5);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && location.hasVerticalAccuracy()) {
            payload.put("verticalAccuracy", (double) location.getVerticalAccuracyMeters());
        } else {
            payload.put("verticalAccuracy", JSONObjectNull());
        }
        if (location.hasSpeed()) {
            payload.put("speed", (double) location.getSpeed());
        } else {
            payload.put("speed", JSONObjectNull());
        }
        if (location.hasBearing()) {
            payload.put("bearing", (double) location.getBearing());
        } else {
            payload.put("bearing", JSONObjectNull());
        }
        payload.put("provider", location.getProvider() != null ? location.getProvider() : "gps");
        payload.put("isMock", isMock);
        payload.put("fixQuality", lastFixQuality != null ? lastFixQuality : JSONObjectNull());
        payload.put("geoidSeparationM", lastGeoidSeparationM != null ? lastGeoidSeparationM : JSONObjectNull());
        payload.put("timestamp", ts);
        return payload;
    }

    private JSObject buildOrientationPayload(float[] R, long nowMs) {
        // Android's R maps device coordinates (+X right, +Y top, +Z out of screen)
        // to World Magnetic ENU (+X Mag East, +Y Mag North, +Z Up):
        //   camRight   = R * [1, 0, 0]  = (R[0], R[3], R[6])
        //   camUp      = R * [0, 1, 0]  = (R[1], R[4], R[7])
        //   camForward = R * [0, 0, -1] = (-R[2], -R[5], -R[8])
        double declDeg = computeDeclinationDeg(nowMs);
        double rad = Math.toRadians(declDeg);
        double cosD = Math.cos(rad);
        double sinD = Math.sin(rad);

        double[] camRight = rotateMagToTrueEnu(R[0], R[3], R[6], cosD, sinD);
        double[] camUp = rotateMagToTrueEnu(R[1], R[4], R[7], cosD, sinD);
        double[] camForward = rotateMagToTrueEnu(-R[2], -R[5], -R[8], cosD, sinD);

        double cameraAzimuthTrueDeg = normalizeAngle360(Math.toDegrees(Math.atan2(camForward[0], camForward[1])));
        double flatAzimuthTrueDeg = normalizeAngle360(Math.toDegrees(Math.atan2(camUp[0], camUp[1])));
        double clampedFwdZ = Math.max(-1.0, Math.min(1.0, camForward[2]));
        double cameraPitchDeg = Math.toDegrees(Math.asin(clampedFwdZ));
        double cameraRollDeg = Math.toDegrees(Math.atan2(camRight[2], camUp[2]));

        JSArray rightArr = new JSArray();
        rightArr.put(round4(camRight[0]));
        rightArr.put(round4(camRight[1]));
        rightArr.put(round4(camRight[2]));

        JSArray upArr = new JSArray();
        upArr.put(round4(camUp[0]));
        upArr.put(round4(camUp[1]));
        upArr.put(round4(camUp[2]));

        JSArray fwdArr = new JSArray();
        fwdArr.put(round4(camForward[0]));
        fwdArr.put(round4(camForward[1]));
        fwdArr.put(round4(camForward[2]));

        JSObject payload = new JSObject();
        payload.put("available", true);
        payload.put("cameraAzimuthTrueDeg", round2(cameraAzimuthTrueDeg));
        payload.put("flatAzimuthTrueDeg", round2(flatAzimuthTrueDeg));
        payload.put("cameraPitchDeg", round2(cameraPitchDeg));
        payload.put("cameraRollDeg", round2(cameraRollDeg));
        payload.put("declinationDeg", round2(declDeg));
        payload.put("magAccuracy", lastMagAccuracy);
        payload.put("camRight", rightArr);
        payload.put("camUp", upArr);
        payload.put("camForward", fwdArr);
        payload.put("timestamp", nowMs);
        return payload;
    }

    private double computeDeclinationDeg(long nowMs) {
        float lat = hasLocationForDeclination ? (float) lastLat : 10.4806f;
        float lng = hasLocationForDeclination ? (float) lastLng : -66.9036f;
        float alt = hasLocationForDeclination ? (float) lastAlt : 0.0f;
        try {
            GeomagneticField field = new GeomagneticField(lat, lng, alt, nowMs);
            float decl = field.getDeclination();
            if (Float.isFinite(decl)) {
                return decl;
            }
        } catch (Exception ignored) {
        }
        return -11.8;
    }

    private static double[] rotateMagToTrueEnu(double eMag, double nMag, double u, double cosD, double sinD) {
        // Clockwise rotation by declinationDeg (e.g., negative declination in VE shifts Mag North west -> True North)
        double eTrue = eMag * cosD + nMag * sinD;
        double nTrue = -eMag * sinD + nMag * cosD;
        return new double[] { eTrue, nTrue, u };
    }

    private static double normalizeAngle360(double deg) {
        if (!Double.isFinite(deg)) return 0.0;
        return ((deg % 360.0) + 360.0) % 360.0;
    }

    private static double round2(double v) {
        return Math.round(v * 100.0) / 100.0;
    }

    private static double round4(double v) {
        return Math.round(v * 10000.0) / 10000.0;
    }

    private void parseNmeaSentence(String raw) {
        if (raw == null || raw.isEmpty()) return;
        String sentence = raw.trim();
        if (!sentence.startsWith("$")) return;

        int starIdx = sentence.indexOf('*');
        if (starIdx > 0) {
            sentence = sentence.substring(0, starIdx);
        }

        String[] parts = sentence.split(",", -1);
        if (parts.length < 12) return;

        String header = parts[0].toUpperCase(Locale.US);
        if (header.endsWith("GSA") && parts.length >= 18) {
            Double pd = tryParsePositiveDouble(parts[15]);
            Double hd = tryParsePositiveDouble(parts[16]);
            Double vd = tryParsePositiveDouble(parts[17]);
            if (pd != null) lastPdop = pd;
            if (hd != null) lastHdop = hd;
            if (vd != null) lastVdop = vd;
        } else if (header.endsWith("GGA") && parts.length >= 12) {
            Integer fq = tryParseNonNegativeInt(parts[6]);
            Double hd = tryParsePositiveDouble(parts[8]);
            Double geoidSep = tryParseSignedDouble(parts[11]);
            if (fq != null) lastFixQuality = fq;
            if (hd != null) lastGgaHdop = hd;
            if (geoidSep != null) lastGeoidSeparationM = geoidSep;
        }
    }

    private static Integer tryParseNonNegativeInt(String raw) {
        if (raw == null) return null;
        String s = raw.trim();
        if (s.isEmpty()) return null;
        try {
            int val = Integer.parseInt(s);
            return val >= 0 ? val : null;
        } catch (NumberFormatException e) {
            return null;
        }
    }

    private static Double tryParsePositiveDouble(String raw) {
        if (raw == null) return null;
        String s = raw.trim();
        if (s.isEmpty()) return null;
        try {
            double val = Double.parseDouble(s);
            return Double.isFinite(val) && val > 0 ? val : null;
        } catch (NumberFormatException e) {
            return null;
        }
    }

    private static Double tryParseSignedDouble(String raw) {
        if (raw == null) return null;
        String s = raw.trim();
        if (s.isEmpty()) return null;
        try {
            double val = Double.parseDouble(s);
            return Double.isFinite(val) ? val : null;
        } catch (NumberFormatException e) {
            return null;
        }
    }

    private JSObject buildPayloadFromStatus(GnssStatus status, long nowMs) {
        JSArray satArray = new JSArray();
        int total = 0;
        int used = 0;

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && status != null) {
            total = status.getSatelliteCount();
            for (int i = 0; i < total; i++) {
                int cType = status.getConstellationType(i);
                int svid = status.getSvid(i);
                boolean inFix = status.usedInFix(i);
                if (inFix) used++;

                String prefix;
                String constellation;
                switch (cType) {
                    case GnssStatus.CONSTELLATION_GPS:
                        prefix = "G";
                        constellation = "GPS";
                        break;
                    case GnssStatus.CONSTELLATION_GLONASS:
                        prefix = "R";
                        constellation = "GLONASS";
                        break;
                    case GnssStatus.CONSTELLATION_GALILEO:
                        prefix = "E";
                        constellation = "GALILEO";
                        break;
                    case GnssStatus.CONSTELLATION_BEIDOU:
                        prefix = "C";
                        constellation = "BEIDOU";
                        break;
                    case GnssStatus.CONSTELLATION_QZSS:
                        prefix = "J";
                        constellation = "QZSS";
                        break;
                    case GnssStatus.CONSTELLATION_SBAS:
                        prefix = "S";
                        constellation = "SBAS";
                        break;
                    case 7:
                        prefix = "I";
                        constellation = "NAVIC";
                        break;
                    default:
                        prefix = "U";
                        constellation = "OTHER";
                        break;
                }

                JSObject item = new JSObject();
                item.put("prn", String.format(Locale.US, "%s%02d", prefix, svid));
                item.put("svid", svid);
                item.put("constellation", constellation);
                item.put("elevationDeg", Math.round(status.getElevationDegrees(i) * 10.0) / 10.0);
                item.put("azimuthDeg", Math.round(status.getAzimuthDegrees(i) * 10.0) / 10.0);
                item.put("cn0DbHz", Math.round(status.getCn0DbHz(i) * 10.0) / 10.0);
                item.put("usedInFix", inFix);
                item.put("hasEphemeris", status.hasEphemerisData(i));
                item.put("hasAlmanac", status.hasAlmanacData(i));
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && status.hasCarrierFrequencyHz(i)) {
                    double mhz = status.getCarrierFrequencyHz(i) / 1_000_000.0;
                    item.put("carrierFrequencyMhz", Math.round(mhz * 100.0) / 100.0);
                } else {
                    item.put("carrierFrequencyMhz", JSONObjectNull());
                }
                satArray.put(item);
            }
        }

        JSObject payload = new JSObject();
        payload.put("satellites", satArray);
        payload.put("usedCount", used);
        payload.put("visibleCount", total);
        payload.put("pdop", lastPdop);
        payload.put("hdop", lastHdop != null ? lastHdop : lastGgaHdop);
        payload.put("vdop", lastVdop);
        payload.put("fixQuality", lastFixQuality != null ? lastFixQuality : JSONObjectNull());
        payload.put("geoidSeparationM", lastGeoidSeparationM != null ? lastGeoidSeparationM : JSONObjectNull());
        payload.put("timestamp", nowMs);
        return payload;
    }

    private static Object JSONObjectNull() {
        return org.json.JSONObject.NULL;
    }
}
