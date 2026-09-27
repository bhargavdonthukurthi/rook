#!/bin/bash
set -e

if [ "$EUID" -ne 0 ]; then
  echo "Error: Please run as root: sudo ./fix_touchpad.sh"
  exit 1
fi

echo "=== 1. Updating udev power rule to prevent future sleep freezes ==="
cat << 'EOF' > /etc/udev/rules.d/99-touchpad-power.rules
# Keep Intel Serial IO I2C Controller awake
ACTION=="add", SUBSYSTEM=="pci", ATTR{vendor}=="0x8086", ATTR{device}=="0x9de8", ATTR{power/control}="on"
ACTION=="add", SUBSYSTEM=="pci", KERNELS=="0000:00:15.0", ATTR{power/control}="on"
ACTION=="add", SUBSYSTEM=="pci", KERNELS=="0000:00:15.1", ATTR{power/control}="on"
EOF
udevadm control --reload-rules 2>/dev/null || true

echo "=== 2. Waking Intel LPSS I2C controllers and disabling D3cold ==="
for dev in "0000:00:15.0" "0000:00:15.1"; do
    if [ -d "/sys/devices/pci0000:00/$dev" ]; then
        echo "Configuring $dev..."
        echo "on" > "/sys/devices/pci0000:00/$dev/power/control" 2>/dev/null || true
        echo "0" > "/sys/devices/pci0000:00/$dev/d3cold_allowed" 2>/dev/null || true
    fi
done

echo "=== 3. Resetting / rebinding Intel LPSS driver ==="
for dev in "0000:00:15.0" "0000:00:15.1"; do
    if [ -d "/sys/devices/pci0000:00/$dev" ]; then
        echo "Resetting driver for $dev..."
        echo -n "$dev" > /sys/bus/pci/drivers/intel-lpss/unbind 2>/dev/null || true
        sleep 0.5
        echo -n "$dev" > /sys/bus/pci/drivers/intel-lpss/bind 2>/dev/null || true
        sleep 0.5
        echo "on" > "/sys/devices/pci0000:00/$dev/power/control" 2>/dev/null || true
    fi
done

echo "=== 4. Reloading i2c_hid drivers ==="
modprobe -r i2c_hid_acpi i2c_hid 2>/dev/null || true
sleep 1
modprobe i2c_hid_acpi
sleep 1

echo "=== 5. Binding DELL08BC:00 if needed ==="
if [ -d "/sys/bus/i2c/devices/i2c-DELL08BC:00" ] && [ ! -e "/sys/bus/i2c/devices/i2c-DELL08BC:00/driver" ]; then
    echo "Attempting direct bind to i2c_hid_acpi..."
    echo "i2c-DELL08BC:00" > /sys/bus/i2c/drivers/i2c_hid_acpi/bind 2>/dev/null || true
fi

echo "=== 6. Rescanning PS/2 AUX fallback ==="
if [ -e "/sys/bus/serio/devices/serio1/drvctl" ]; then
    echo -n "rescan" > /sys/bus/serio/devices/serio1/drvctl 2>/dev/null || true
    modprobe -r psmouse 2>/dev/null || true
    sleep 0.5
    modprobe psmouse 2>/dev/null || true
fi

echo ""
echo "=== Detection Result ==="
if grep -qi -E "touchpad|DELL08BC" /proc/bus/input/devices; then
    echo "SUCCESS: Touchpad detected in system input devices!"
    grep -E "N: Name=" /proc/bus/input/devices | grep -i -E "touchpad|dell|mouse"
else
    echo "Touchpad still not detected via software reset. Checking kernel log tail:"
    dmesg | tail -n 12
    echo ""
    echo "NOTE: If the touchpad microcontroller has frozen at the hardware/EC level,"
    echo "please perform a quick Dell hardware reset:"
    echo "1. Shut down the laptop."
    echo "2. Unplug the power adapter."
    echo "3. Press and hold the power button for 15-20 seconds (resets the embedded controller)."
    echo "4. Turn the laptop back on."
fi
