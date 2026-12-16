package streamsim

import (
	"bytes"
	"encoding/csv"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strconv"
)

const LatePolicy = "Each of the two channels is processed independently. A packet is late when its event time is at or below an already committed event time, or older than maxSeenEvent - reorderWindowMs on arrival. Late packets are logged to late_messages.csv and dropped from the primary replay. Out-of-order packets inside the reorder window are buffered and committed in ascending event-time order. At end of stream the remaining buffer is flushed in event-time order."

type InputReport struct {
	NavPackets int `json:"nav_packets"`
	BeamPings  int `json:"beam_pings"`
	BeamRows   int `json:"beam_rows"`
}

type OutputReport struct {
	NavRows     int    `json:"nav_rows"`
	BeamPings   int    `json:"beam_pings"`
	BeamRows    int    `json:"beam_rows"`
	NavSHA256   string `json:"nav_sha256"`
	BeamsSHA256 string `json:"beams_sha256"`
}

type Report struct {
	Scenario        string          `json:"scenario"`
	Seed            uint64          `json:"seed"`
	ReorderWindowMs int64           `json:"reorder_window_ms"`
	LatePolicy      string          `json:"late_policy"`
	StreamStartMs   int64           `json:"stream_start_ms"`
	StreamStartUtc  string          `json:"stream_start_utc"`
	Input           InputReport     `json:"input"`
	Channels        []ChannelReport `json:"channels"`
	Output          OutputReport    `json:"output"`
}

type RunResult struct {
	Config        Config
	Survey        *Survey
	NavCommitted  []Packet
	BeamCommitted []Packet
	NavReport     ChannelReport
	BeamReport    ChannelReport
	Output        OutputReport
	Report        Report
}

func buildPackets(survey *Survey) (navPackets []Packet, beamPackets []Packet, streamStartMs int64) {
	streamStartMs = 0
	first := true
	for i, row := range survey.Nav {
		navPackets = append(navPackets, Packet{
			Channel: "navigation",
			Seq:     i,
			EventMs: row.EventMs,
			Key:     "nav@" + formatUtcMs(row.EventMs),
			Raw:     []string{row.Raw},
		})
		if first || row.EventMs < streamStartMs {
			streamStartMs = row.EventMs
			first = false
		}
	}
	for i, ping := range survey.Pings {
		beamPackets = append(beamPackets, Packet{
			Channel: "bathymetry",
			Seq:     i,
			EventMs: ping.EventMs,
			Key:     ping.Key + "@" + formatUtcMs(ping.EventMs),
			Raw:     ping.Raw,
		})
		if first || ping.EventMs < streamStartMs {
			streamStartMs = ping.EventMs
			first = false
		}
	}
	return navPackets, beamPackets, streamStartMs
}

// Run reads nav.csv and beams.csv from inputDir, simulates the two independent
// channels and writes nav.csv, beams.csv, receiver_report.json and
// late_messages.csv into outDir.
func Run(inputDir string, outDir string, cfg Config) (*RunResult, error) {
	survey, err := ReadSurvey(inputDir)
	if err != nil {
		return nil, err
	}
	navPackets, beamPackets, streamStartMs := buildPackets(survey)
	navRNG := NewPRNG(cfg.Seed*2 + 1)
	beamRNG := NewPRNG(cfg.Seed*2 + 2)
	navCommitted, navReport, _ := simulateChannel(
		"navigation", navPackets, cfg.NavLossRate,
		cfg.NavDelayMinMs, cfg.NavDelayMaxMs, cfg.ReorderWindowMs, streamStartMs, navRNG,
	)
	beamCommitted, beamReport, _ := simulateChannel(
		"bathymetry", beamPackets, cfg.BeamLossRate,
		cfg.BeamDelayMinMs, cfg.BeamDelayMaxMs, cfg.ReorderWindowMs, streamStartMs, beamRNG,
	)
	if navReport.LostPackets == nil {
		navReport.LostPackets = []LostRecord{}
	}
	if navReport.LateMessages == nil {
		navReport.LateMessages = []LateRecord{}
	}
	if beamReport.LostPackets == nil {
		beamReport.LostPackets = []LostRecord{}
	}
	if beamReport.LateMessages == nil {
		beamReport.LateMessages = []LateRecord{}
	}

	var navBuf bytes.Buffer
	navBuf.WriteString(survey.NavHeader)
	navBuf.WriteByte('\n')
	navRows := 0
	for _, pkt := range navCommitted {
		for _, raw := range pkt.Raw {
			navBuf.WriteString(raw)
			navBuf.WriteByte('\n')
			navRows++
		}
	}

	var beamBuf bytes.Buffer
	beamBuf.WriteString(survey.BeamHeader)
	beamBuf.WriteByte('\n')
	beamRows := 0
	for _, pkt := range beamCommitted {
		for _, raw := range pkt.Raw {
			beamBuf.WriteString(raw)
			beamBuf.WriteByte('\n')
			beamRows++
		}
	}

	if err := os.MkdirAll(outDir, 0o755); err != nil {
		return nil, err
	}
	if err := os.WriteFile(filepath.Join(outDir, "nav.csv"), navBuf.Bytes(), 0o644); err != nil {
		return nil, err
	}
	if err := os.WriteFile(filepath.Join(outDir, "beams.csv"), beamBuf.Bytes(), 0o644); err != nil {
		return nil, err
	}

	beamRowsInput := 0
	for _, ping := range survey.Pings {
		beamRowsInput += len(ping.Raw)
	}
	output := OutputReport{
		NavRows:     navRows,
		BeamPings:   len(beamCommitted),
		BeamRows:    beamRows,
		NavSHA256:   sha256Hex(navBuf.Bytes()),
		BeamsSHA256: sha256Hex(beamBuf.Bytes()),
	}
	report := Report{
		Scenario:        cfg.Scenario,
		Seed:            cfg.Seed,
		ReorderWindowMs: cfg.ReorderWindowMs,
		LatePolicy:      LatePolicy,
		StreamStartMs:   streamStartMs,
		StreamStartUtc:  formatUtcMs(streamStartMs),
		Input: InputReport{
			NavPackets: len(survey.Nav),
			BeamPings:  len(survey.Pings),
			BeamRows:   beamRowsInput,
		},
		Channels: []ChannelReport{navReport, beamReport},
		Output:   output,
	}
	reportBytes, err := json.MarshalIndent(report, "", "  ")
	if err != nil {
		return nil, err
	}
	reportBytes = append(reportBytes, '\n')
	if err := os.WriteFile(filepath.Join(outDir, "receiver_report.json"), reportBytes, 0o644); err != nil {
		return nil, err
	}

	/* Audit file for every late message. */
	late := append([]LateRecord{}, navReport.LateMessages...)
	late = append(late, beamReport.LateMessages...)
	sort.SliceStable(late, func(i, j int) bool {
		if late[i].ArrivalOffset != late[j].ArrivalOffset {
			return late[i].ArrivalOffset < late[j].ArrivalOffset
		}
		if late[i].Channel != late[j].Channel {
			return late[i].Channel < late[j].Channel
		}
		return late[i].EventMs < late[j].EventMs
	})
	var lateBuf bytes.Buffer
	lateWriter := csv.NewWriter(&lateBuf)
	_ = lateWriter.Write([]string{"channel", "event_utc", "event_offset_ms", "arrival_offset_ms", "key", "reason"})
	for _, item := range late {
		_ = lateWriter.Write([]string{
			item.Channel,
			item.EventUtc,
			strconv.FormatInt(item.EventOffsetMs, 10),
			strconv.FormatInt(item.ArrivalOffset, 10),
			item.Key,
			item.Reason,
		})
	}
	lateWriter.Flush()
	if err := lateWriter.Error(); err != nil {
		return nil, err
	}
	if err := os.WriteFile(filepath.Join(outDir, "late_messages.csv"), lateBuf.Bytes(), 0o644); err != nil {
		return nil, err
	}

	return &RunResult{
		Config:        cfg,
		Survey:        survey,
		NavCommitted:  navCommitted,
		BeamCommitted: beamCommitted,
		NavReport:     navReport,
		BeamReport:    beamReport,
		Output:        output,
		Report:        report,
	}, nil
}

func summarizeReport(report Report) string {
	return fmt.Sprintf("scenario=%s seed=%d window=%dms nav=%d/%d lost=%d late=%d beams=%d/%d lost=%d late=%d",
		report.Scenario, report.Seed, report.ReorderWindowMs,
		report.Channels[0].PacketsCommit, report.Channels[0].PacketsSent,
		report.Channels[0].TransportLost, report.Channels[0].LateDropped,
		report.Channels[1].PacketsCommit, report.Channels[1].PacketsSent,
		report.Channels[1].TransportLost, report.Channels[1].LateDropped)
}
