// theos-ble: the Bluetooth bridge for the Deity Theos plugin (macOS).
//
// A child process the plugin owns and can kill. It owns the Bluetooth radio
// and speaks JSON lines on stdio:
//
//   in :  {"id":1,"op":"scan","on":true}
//   out:  {"id":1,"ok":true}
//   out:  {"event":"state","state":"poweredOn"}
//   out:  {"event":"advert","peripheral":"<uuid>","rssi":-58,"name":"...","mfgHex":"f603b0..."}
//   in :  {"id":2,"op":"connect","peripheral":"<uuid>","timeoutMs":15000}
//   out:  {"id":2,"ok":true,"info":{...}}
//   in :  {"id":3,"op":"write","peripheral":"<uuid>","dataHex":"a006ffffffa3"}
//   out:  {"id":3,"ok":true}
//   out:  {"event":"notify","peripheral":"<uuid>","dataHex":"b8..."}
//   out:  {"event":"disconnect","peripheral":"<uuid>","error":"..."}
//   in :  {"id":4,"op":"disconnect","peripheral":"<uuid>"}
//
// Build: scripts/build-ble-helper.sh

import CoreBluetooth
import Foundation

let serviceUUID = CBUUID(string: "FF01")
let writeUUID = CBUUID(string: "FF02")
let notifyUUID = CBUUID(string: "FF03")

func hex(_ data: Data) -> String { data.map { String(format: "%02x", $0) }.joined() }
func unhex(_ text: String) -> Data? {
  var out = Data()
  var index = text.startIndex
  while index < text.endIndex {
    guard let next = text.index(index, offsetBy: 2, limitedBy: text.endIndex),
          let byte = UInt8(text[index..<next], radix: 16) else { return nil }
    out.append(byte)
    index = next
  }
  return out
}

func stateName(_ state: CBManagerState) -> String {
  switch state {
  case .poweredOn: return "poweredOn"
  case .poweredOff: return "poweredOff"
  case .unauthorized: return "unauthorized"
  case .unsupported: return "unsupported"
  case .resetting: return "resetting"
  default: return "unknown"
  }
}

func properties(_ p: CBCharacteristicProperties) -> [String] {
  var out: [String] = []
  if p.contains(.read) { out.append("read") }
  if p.contains(.write) { out.append("write") }
  if p.contains(.writeWithoutResponse) { out.append("writeWithoutResponse") }
  if p.contains(.notify) { out.append("notify") }
  if p.contains(.indicate) { out.append("indicate") }
  return out
}

final class Link {
  let peripheral: CBPeripheral
  var writeChar: CBCharacteristic?
  var notifyChar: CBCharacteristic?
  var connectId: Int?
  var ready = false
  var services: [String] = []
  var pendingWrites: [Int] = []
  init(_ peripheral: CBPeripheral) { self.peripheral = peripheral }
}

final class Bridge: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate {
  let queue = DispatchQueue(label: "theos-ble")
  var central: CBCentralManager!
  var seen: [UUID: CBPeripheral] = [:]
  var links: [UUID: Link] = [:]
  var lastAdvert: [UUID: (Data, Date)] = [:]
  var wantScan = false
  var scanAll = false

  override init() {
    super.init()
    central = CBCentralManager(delegate: self, queue: queue)
  }

  // ------------------------------------------------------------ output
  func send(_ object: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: object) else { return }
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data([0x0a]))
  }
  func ok(_ id: Int, _ extra: [String: Any] = [:]) {
    var object: [String: Any] = ["id": id, "ok": true]
    for (k, v) in extra { object[k] = v }
    send(object)
  }
  func fail(_ id: Int, _ error: String) { send(["id": id, "ok": false, "error": error]) }

  // ------------------------------------------------------------ input
  func handle(_ message: [String: Any]) {
    guard let id = message["id"] as? Int, let op = message["op"] as? String else { return }
    switch op {
    case "state":
      ok(id, ["state": stateName(central.state)])
    case "scan":
      wantScan = (message["on"] as? Bool) ?? true
      scanAll = (message["all"] as? Bool) ?? false
      applyScan()
      ok(id)
    case "connect":
      connect(id, message)
    case "write":
      write(id, message)
    case "disconnect":
      if let link = link(message) { central.cancelPeripheralConnection(link.peripheral) }
      ok(id)
    default:
      fail(id, "unknown op \(op)")
    }
  }

  func link(_ message: [String: Any]) -> Link? {
    guard let text = message["peripheral"] as? String, let uuid = UUID(uuidString: text) else { return nil }
    return links[uuid]
  }

  func applyScan() {
    guard central.state == .poweredOn else { return }
    if wantScan {
      central.scanForPeripherals(withServices: nil, options: [CBCentralManagerScanOptionAllowDuplicatesKey: true])
    } else if central.isScanning {
      central.stopScan()
    }
  }

  func connect(_ id: Int, _ message: [String: Any]) {
    guard central.state == .poweredOn else { return fail(id, "Bluetooth is \(stateName(central.state))") }
    guard let text = message["peripheral"] as? String, let uuid = UUID(uuidString: text) else {
      return fail(id, "no peripheral given")
    }
    guard let peripheral = seen[uuid] ?? central.retrievePeripherals(withIdentifiers: [uuid]).first else {
      return fail(id, "the unit has not been seen")
    }
    if let old = links[uuid], old.ready { return ok(id, ["info": info(old)]) }
    let link = Link(peripheral)
    link.connectId = id
    links[uuid] = link
    peripheral.delegate = self
    central.connect(peripheral, options: nil)
    let timeout = Double((message["timeoutMs"] as? Int) ?? 15000) / 1000
    queue.asyncAfter(deadline: .now() + timeout) { [weak self, weak link] in
      guard let self = self, let link = link, let pending = link.connectId, pending == id else { return }
      link.connectId = nil
      self.links[uuid] = nil
      self.central.cancelPeripheralConnection(peripheral)
      self.fail(id, "the unit did not finish connecting")
    }
  }

  func info(_ link: Link) -> [String: Any] {
    return [
      "services": link.services,
      "write": properties(link.writeChar?.properties ?? []),
      "notify": properties(link.notifyChar?.properties ?? []),
      "maxWrite": link.peripheral.maximumWriteValueLength(for: .withoutResponse),
    ]
  }

  func write(_ id: Int, _ message: [String: Any]) {
    guard let link = link(message), link.ready, let char = link.writeChar else { return fail(id, "the unit is not connected") }
    guard let text = message["dataHex"] as? String, let data = unhex(text) else { return fail(id, "bad data") }
    let without = char.properties.contains(.writeWithoutResponse)
    let limit = link.peripheral.maximumWriteValueLength(for: without ? .withoutResponse : .withResponse)
    guard data.count <= limit else { return fail(id, "frame of \(data.count) bytes is longer than the link allows (\(limit))") }
    if without {
      link.peripheral.writeValue(data, for: char, type: .withoutResponse)
      ok(id)
    } else {
      link.pendingWrites.append(id)
      link.peripheral.writeValue(data, for: char, type: .withResponse)
    }
  }

  func failConnect(_ link: Link, _ error: String) {
    guard let id = link.connectId else { return }
    link.connectId = nil
    links[link.peripheral.identifier] = nil
    central.cancelPeripheralConnection(link.peripheral)
    fail(id, error)
  }

  // ------------------------------------------------------------ central
  func centralManagerDidUpdateState(_ central: CBCentralManager) {
    send(["event": "state", "state": stateName(central.state)])
    applyScan()
  }

  func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral,
                      advertisementData: [String: Any], rssi RSSI: NSNumber) {
    guard let mfg = advertisementData[CBAdvertisementDataManufacturerDataKey] as? Data, mfg.count >= 3 else { return }
    let flagged = (mfg[0] == 0xf6 && mfg[1] == 0x03) || (mfg[0] == 0x11 && mfg[1] == 0x02)
    guard flagged || scanAll else { return }
    let id = peripheral.identifier
    seen[id] = peripheral
    let now = Date()
    if let (data, at) = lastAdvert[id], data == mfg, now.timeIntervalSince(at) < 1 { return }
    lastAdvert[id] = (mfg, now)
    var event: [String: Any] = ["event": "advert", "peripheral": id.uuidString, "rssi": RSSI.intValue, "mfgHex": hex(mfg)]
    if let name = advertisementData[CBAdvertisementDataLocalNameKey] as? String { event["name"] = name }
    send(event)
  }

  func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
    peripheral.discoverServices(nil)
  }

  func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
    if let link = links[peripheral.identifier] { failConnect(link, error?.localizedDescription ?? "the connection failed") }
  }

  func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
    guard let link = links[peripheral.identifier] else { return }
    links[peripheral.identifier] = nil
    if let id = link.connectId {
      link.connectId = nil
      fail(id, error?.localizedDescription ?? "the unit disconnected")
      return
    }
    for id in link.pendingWrites { fail(id, "the unit disconnected") }
    var event: [String: Any] = ["event": "disconnect", "peripheral": peripheral.identifier.uuidString]
    if let error = error { event["error"] = error.localizedDescription }
    send(event)
  }

  // ------------------------------------------------------------ peripheral
  func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
    guard let link = links[peripheral.identifier] else { return }
    link.services = (peripheral.services ?? []).map { $0.uuid.uuidString }
    guard let service = peripheral.services?.first(where: { $0.uuid == serviceUUID }) else {
      return failConnect(link, "the unit has no control service (found: \(link.services.joined(separator: ", ")))")
    }
    peripheral.discoverCharacteristics(nil, for: service)
  }

  func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
    guard let link = links[peripheral.identifier], service.uuid == serviceUUID else { return }
    link.writeChar = service.characteristics?.first(where: { $0.uuid == writeUUID })
    link.notifyChar = service.characteristics?.first(where: { $0.uuid == notifyUUID })
    guard link.writeChar != nil, let notify = link.notifyChar else {
      let found = (service.characteristics ?? []).map { $0.uuid.uuidString }.joined(separator: ", ")
      return failConnect(link, "the control service lacks its characteristics (found: \(found))")
    }
    peripheral.setNotifyValue(true, for: notify)
  }

  func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: Error?) {
    guard let link = links[peripheral.identifier], characteristic.uuid == notifyUUID, let id = link.connectId else { return }
    if let error = error { return failConnect(link, "notifications were refused: \(error.localizedDescription)") }
    link.connectId = nil
    link.ready = true
    ok(id, ["info": info(link)])
  }

  func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
    guard characteristic.uuid == notifyUUID, let value = characteristic.value else { return }
    send(["event": "notify", "peripheral": peripheral.identifier.uuidString, "dataHex": hex(value)])
  }

  func peripheral(_ peripheral: CBPeripheral, didWriteValueFor characteristic: CBCharacteristic, error: Error?) {
    guard let link = links[peripheral.identifier], !link.pendingWrites.isEmpty else { return }
    let id = link.pendingWrites.removeFirst()
    if let error = error { fail(id, error.localizedDescription) } else { ok(id) }
  }
}

let bridge = Bridge()

// stdin: one JSON object per line. When it closes, the plugin is gone.
Thread.detachNewThread {
  while let line = readLine(strippingNewline: true) {
    guard let data = line.data(using: .utf8),
          let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { continue }
    bridge.queue.async { bridge.handle(object) }
  }
  exit(0)
}

dispatchMain()
