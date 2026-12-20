package streamsim

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func makePacket(seq int, eventMs int64, key string) Packet {
	return Packet{
		Channel: "test",
		Seq:     seq,
		EventMs: eventMs,
		Key:     key,
		Raw:     []string{key},
	}
}

func TestChannelReceiverReordersWithinWindow(t *testing.T) {
	receiver := NewChannelReceiver("test", 600, 0)
	// Arrival order 1000 then 500, both inside the 600 ms reorder window.
	receiver.Receive(makePacket(1, 1000, "b"), 1000)
	receiver.Receive(makePacket(0, 500, "a"), 1200)
	receiver.Close()
	if len(receiver.late) != 0 {
		t.Fatalf("unexpected late messages: %+v", receiver.late)
	}
	if len(receiver.committed) != 2 || receiver.committed[0].EventMs != 500 || receiver.committed[1].EventMs != 1000 {
		t.Fatalf("expected ascending commit order 500,1000; got %+v", receiver.committed)
	}
}

func TestChannelReceiverDropsLateMessages(t *testing.T) {
	// Event 500 arrives after maxSeen=2000 and watermark=1400.
	receiver := NewChannelReceiver("test", 600, 0)
	receiver.Receive(makePacket(0, 0, "zero"), 0)
	receiver.Receive(makePacket(2, 2000, "two"), 2000)
	receiver.Receive(makePacket(1, 500, "late"), 2500)
	receiver.Close()
	if len(receiver.late) != 1 {
		t.Fatalf("expected one late message, got %d", len(receiver.late))
	}
	if receiver.late[0].Key != "late" {
		t.Fatalf("wrong late key: %+v", receiver.late[0])
	}
	if receiver.late[0].Reason != "older_than_watermark" {
		t.Fatalf("unexpected late reason: %q", receiver.late[0].Reason)
	}
	for _, pkt := range receiver.committed {
		if pkt.Key == "late" {
			t.Fatalf("late packet was committed")
		}
	}
	if len(receiver.committed) != 2 {
		t.Fatalf("expected 2 committed packets, got %d", len(receiver.committed))
	}

	// Event 500 arrives after 1000 and 2000 were already committed.
	receiver2 := NewChannelReceiver("test", 600, 0)
	receiver2.Receive(makePacket(0, 0, "zero"), 0)
	receiver2.Receive(makePacket(1, 1000, "one"), 1000)
	receiver2.Receive(makePacket(2, 2000, "two"), 2000)
	receiver2.Receive(makePacket(3, 500, "too-old"), 2500)
	receiver2.Close()
	if len(receiver2.late) != 1 || receiver2.late[0].Reason != "event_at_or_before_committed" {
		t.Fatalf("expected event_at_or_before_committed late record, got %+v", receiver2.late)
	}
}

func TestSimulationIsDeterministicAndAccountsForPackets(t *testing.T) {
	packets := make([]Packet, 0, 100)
	for i := 0; i < 100; i++ {
		packets = append(packets, makePacket(i, int64(i)*1000, "p"))
	}
	run := func(seed uint64) ([]Packet, ChannelReport) {
		rng := NewPRNG(seed*2 + 1)
		committed, report, _ := simulateChannel("test", packets, 0.1, 25, 1500, 600, 0, rng)
		return committed, report
	}
	committedA, reportA := run(2026)
	committedB, reportB := run(2026)
	if !reflect.DeepEqual(committedA, committedB) || !reflect.DeepEqual(reportA, reportB) {
		t.Fatalf("same seed produced different results")
	}
	committedC, reportC := run(2027)
	if reflect.DeepEqual(reportA, reportC) && reflect.DeepEqual(committedA, committedC) {
		t.Fatalf("different seed produced identical results")
	}
	if reportA.TransportLost != 100-reportA.Delivered {
		t.Fatalf("lost+delivered accounting broken: lost=%d delivered=%d", reportA.TransportLost, reportA.Delivered)
	}
	if reportA.PacketsCommit+reportA.LateDropped != reportA.Delivered {
		t.Fatalf("commit+late accounting broken: committed=%d late=%d delivered=%d",
			reportA.PacketsCommit, reportA.LateDropped, reportA.Delivered)
	}
}

func writeSmallSurvey(t *testing.T, dir string) (string, string) {
	t.Helper()
	nav := strings.Join([]string{
		"t,lon,lat,heading_deg,fix_valid",
		"2026-05-01T06:00:00.000Z,30.0000000000,60.0000000000,0.0,1",
		"2026-05-01T06:00:01.000Z,30.0000000000,60.0000002700,0.0,1",
		"2026-05-01T06:00:02.000Z,30.0000000000,60.0000005400,0.0,1",
	}, "\n") + "\n"
	beams := strings.Join([]string{
		"t,line_id,ping_id,beam_id,across_m,along_m,depth_m",
		"2026-05-01T06:00:00.000Z,1,1,0,-0.5,0.0,10.000",
		"2026-05-01T06:00:00.000Z,1,1,1,0.0,0.0,10.100",
		"2026-05-01T06:00:00.000Z,1,1,2,0.5,0.0,10.200",
		"2026-05-01T06:00:00.200Z,1,2,0,-0.5,0.0,10.000",
		"2026-05-01T06:00:00.200Z,1,2,1,0.0,0.0,10.100",
		"2026-05-01T06:00:00.200Z,1,2,2,0.5,0.0,10.200",
	}, "\n") + "\n"
	if err := os.WriteFile(filepath.Join(dir, "nav.csv"), []byte(nav), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "beams.csv"), []byte(beams), 0o644); err != nil {
		t.Fatal(err)
	}
	return nav, beams
}

func TestIdealRunReproducesInputExactly(t *testing.T) {
	inputDir := t.TempDir()
	outputDir := t.TempDir()
	nav, beams := writeSmallSurvey(t, inputDir)
	cfg, err := NewConfig("ideal", 42, Overrides{})
	if err != nil {
		t.Fatal(err)
	}
	result, err := Run(inputDir, outputDir, cfg)
	if err != nil {
		t.Fatal(err)
	}
	outNav, err := os.ReadFile(filepath.Join(outputDir, "nav.csv"))
	if err != nil {
		t.Fatal(err)
	}
	outBeams, err := os.ReadFile(filepath.Join(outputDir, "beams.csv"))
	if err != nil {
		t.Fatal(err)
	}
	if string(outNav) != nav {
		t.Fatalf("ideal nav.csv differs from input")
	}
	if string(outBeams) != beams {
		t.Fatalf("ideal beams.csv differs from input")
	}
	if result.NavReport.TransportLost != 0 || result.NavReport.LateDropped != 0 ||
		result.BeamReport.TransportLost != 0 || result.BeamReport.LateDropped != 0 {
		t.Fatalf("ideal scenario dropped packets: %+v %+v", result.NavReport, result.BeamReport)
	}
	if result.Output.NavRows != 3 || result.Output.BeamPings != 2 || result.Output.BeamRows != 6 {
		t.Fatalf("unexpected output counts: %+v", result.Output)
	}
	reportBytes, err := os.ReadFile(filepath.Join(outputDir, "receiver_report.json"))
	if err != nil {
		t.Fatal(err)
	}
	var decoded Report
	if err := json.Unmarshal(reportBytes, &decoded); err != nil {
		t.Fatal(err)
	}
	if decoded.Scenario != "ideal" || decoded.Channels[0].Channel != "navigation" || decoded.Channels[1].Channel != "bathymetry" {
		t.Fatalf("unexpected report: %+v", decoded)
	}
}

func TestAdditionalScenarioPresets(t *testing.T) {
	lossy, err := NewConfig("lossy", 42, Overrides{})
	if err != nil {
		t.Fatal(err)
	}
	if lossy.Scenario != "lossy" || lossy.NavLossRate != 0.08 || lossy.BeamLossRate != 0.12 ||
		lossy.ReorderWindowMs != 400 || lossy.NavDelayMinMs != 20 || lossy.NavDelayMaxMs != 250 ||
		lossy.BeamDelayMinMs != 20 || lossy.BeamDelayMaxMs != 250 {
		t.Fatalf("unexpected lossy config: %+v", lossy)
	}

	congested, err := NewConfig("congested", 42, Overrides{})
	if err != nil {
		t.Fatal(err)
	}
	if congested.Scenario != "congested" || congested.NavLossRate != 0 || congested.BeamLossRate != 0 ||
		congested.ReorderWindowMs != 2500 || congested.NavDelayMinMs != 50 ||
		congested.NavDelayMaxMs != 2000 || congested.BeamDelayMinMs != 50 ||
		congested.BeamDelayMaxMs != 2000 {
		t.Fatalf("unexpected congested config: %+v", congested)
	}

	if _, err := NewConfig("unknown", 42, Overrides{}); err == nil ||
		!strings.Contains(err.Error(), "lossy or congested") {
		t.Fatalf("unknown scenario error = %v, want it to list the presets", err)
	}
}
