package streamsim

import (
	"bufio"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

const timeLayout = "2006-01-02T15:04:05.000Z"

// Config controls the deterministic simulated transport.
type Config struct {
	Scenario        string
	Seed            uint64
	ReorderWindowMs int64
	NavLossRate     float64
	BeamLossRate    float64
	NavDelayMinMs   int64
	NavDelayMaxMs   int64
	BeamDelayMinMs  int64
	BeamDelayMaxMs  int64
}

func scenarioConfig(name string, seed uint64) (Config, error) {
	switch name {
	case "ideal":
		return Config{
			Scenario:        "ideal",
			Seed:            seed,
			ReorderWindowMs: 500,
			NavLossRate:     0,
			BeamLossRate:    0,
			NavDelayMinMs:   50,
			NavDelayMaxMs:   50,
			BeamDelayMinMs:  50,
			BeamDelayMaxMs:  50,
		}, nil
	case "degraded":
		return Config{
			Scenario:        "degraded",
			Seed:            seed,
			ReorderWindowMs: 600,
			NavLossRate:     0.02,
			BeamLossRate:    0.03,
			NavDelayMinMs:   25,
			NavDelayMaxMs:   1200,
			BeamDelayMinMs:  25,
			BeamDelayMaxMs:  1200,
		}, nil
	case "lossy":
		return Config{
			Scenario:        "lossy",
			Seed:            seed,
			ReorderWindowMs: 400,
			NavLossRate:     0.08,
			BeamLossRate:    0.12,
			NavDelayMinMs:   20,
			NavDelayMaxMs:   250,
			BeamDelayMinMs:  20,
			BeamDelayMaxMs:  250,
		}, nil
	case "congested":
		return Config{
			Scenario:        "congested",
			Seed:            seed,
			ReorderWindowMs: 2500,
			NavLossRate:     0,
			BeamLossRate:    0,
			NavDelayMinMs:   50,
			NavDelayMaxMs:   2000,
			BeamDelayMinMs:  50,
			BeamDelayMaxMs:  2000,
		}, nil
	default:
		return Config{}, fmt.Errorf("unknown scenario %q (expected ideal, degraded, lossy or congested)", name)
	}
}

// ApplyOverrides replaces scenario defaults only when an override is non-negative.
type Overrides struct {
	ReorderWindowMs *int64
	NavLossRate     *float64
	BeamLossRate    *float64
	NavDelayMinMs   *int64
	NavDelayMaxMs   *int64
	BeamDelayMinMs  *int64
	BeamDelayMaxMs  *int64
}

func NewConfig(name string, seed uint64, overrides Overrides) (Config, error) {
	cfg, err := scenarioConfig(name, seed)
	if err != nil {
		return cfg, err
	}
	if overrides.ReorderWindowMs != nil {
		cfg.ReorderWindowMs = *overrides.ReorderWindowMs
	}
	if overrides.NavLossRate != nil {
		cfg.NavLossRate = *overrides.NavLossRate
	}
	if overrides.BeamLossRate != nil {
		cfg.BeamLossRate = *overrides.BeamLossRate
	}
	if overrides.NavDelayMinMs != nil {
		cfg.NavDelayMinMs = *overrides.NavDelayMinMs
	}
	if overrides.NavDelayMaxMs != nil {
		cfg.NavDelayMaxMs = *overrides.NavDelayMaxMs
	}
	if overrides.BeamDelayMinMs != nil {
		cfg.BeamDelayMinMs = *overrides.BeamDelayMinMs
	}
	if overrides.BeamDelayMaxMs != nil {
		cfg.BeamDelayMaxMs = *overrides.BeamDelayMaxMs
	}
	if cfg.ReorderWindowMs < 0 {
		return cfg, errors.New("reorder window must be non-negative")
	}
	if cfg.NavLossRate < 0 || cfg.NavLossRate > 1 || cfg.BeamLossRate < 0 || cfg.BeamLossRate > 1 {
		return cfg, errors.New("loss rates must be in [0, 1]")
	}
	if cfg.NavDelayMinMs < 0 || cfg.NavDelayMaxMs < cfg.NavDelayMinMs ||
		cfg.BeamDelayMinMs < 0 || cfg.BeamDelayMaxMs < cfg.BeamDelayMinMs {
		return cfg, errors.New("delay bounds must satisfy 0 <= min <= max")
	}
	return cfg, nil
}

// PRNG is a small deterministic SplitMix64 generator.
type PRNG struct{ state uint64 }

func NewPRNG(seed uint64) *PRNG { return &PRNG{state: seed} }

func (p *PRNG) NextUint64() uint64 {
	p.state += 0x9e3779b97f4a7c15
	z := p.state
	z = (z ^ (z >> 30)) * 0xbf58476d1ce4e5b9
	z = (z ^ (z >> 27)) * 0x94d049bb133111eb
	return z ^ (z >> 31)
}

func (p *PRNG) Float64() float64 {
	return float64(p.NextUint64()>>11) / float64(uint64(1)<<53)
}

func (p *PRNG) IntRange(min int64, max int64) int64 {
	if max <= min {
		return min
	}
	return min + int64(p.NextUint64()%uint64(max-min+1))
}

// Packet is one message on one of the two independent channels.
type Packet struct {
	Channel string
	Seq     int
	EventMs int64
	Key     string
	Raw     []string
}

type NavRow struct {
	EventMs int64
	Raw     string
}

type PingPacket struct {
	EventMs int64
	Key     string
	Raw     []string
}

type Survey struct {
	NavHeader  string
	BeamHeader string
	Nav        []NavRow
	Pings      []PingPacket
}

func parseTimeMs(text string) (int64, error) {
	trimmed := strings.TrimSpace(text)
	t, err := time.Parse(timeLayout, trimmed)
	if err != nil {
		return 0, fmt.Errorf("invalid UTC time %q: %w", text, err)
	}
	return t.UnixMilli(), nil
}

func splitLine(line string) []string {
	return strings.Split(strings.TrimSuffix(line, "\r"), ",")
}

// ReadSurvey reads the demo-style nav.csv and beams.csv inputs.
func ReadSurvey(dir string) (*Survey, error) {
	navFile, err := os.Open(filepath.Join(dir, "nav.csv"))
	if err != nil {
		return nil, err
	}
	defer navFile.Close()
	navHeader, navRows, err := readNav(navFile)
	if err != nil {
		return nil, fmt.Errorf("nav.csv: %w", err)
	}

	beamFile, err := os.Open(filepath.Join(dir, "beams.csv"))
	if err != nil {
		return nil, err
	}
	defer beamFile.Close()
	beamHeader, pings, err := readBeams(beamFile)
	if err != nil {
		return nil, fmt.Errorf("beams.csv: %w", err)
	}
	return &Survey{NavHeader: navHeader, BeamHeader: beamHeader, Nav: navRows, Pings: pings}, nil
}

func readNav(handle *os.File) (string, []NavRow, error) {
	scanner := bufio.NewScanner(handle)
	scanner.Buffer(make([]byte, 1024*1024), 8*1024*1024)
	header := ""
	rows := []NavRow{}
	lineNo := 0
	for scanner.Scan() {
		lineNo++
		line := strings.TrimSuffix(scanner.Text(), "\r")
		if strings.TrimSpace(line) == "" {
			continue
		}
		if header == "" {
			header = line
			fields := splitLine(line)
			if len(fields) != 5 || fields[0] != "t" || fields[1] != "lon" || fields[2] != "lat" ||
				fields[3] != "heading_deg" || fields[4] != "fix_valid" {
				return "", nil, fmt.Errorf("line %d: unexpected header %q", lineNo, line)
			}
			continue
		}
		fields := splitLine(line)
		if len(fields) != 5 {
			return "", nil, fmt.Errorf("line %d: expected 5 fields, got %d", lineNo, len(fields))
		}
		ms, err := parseTimeMs(fields[0])
		if err != nil {
			return "", nil, fmt.Errorf("line %d: %w", lineNo, err)
		}
		rows = append(rows, NavRow{EventMs: ms, Raw: line})
	}
	if err := scanner.Err(); err != nil {
		return "", nil, err
	}
	if header == "" {
		return "", nil, errors.New("empty file")
	}
	sort.SliceStable(rows, func(i, j int) bool { return rows[i].EventMs < rows[j].EventMs })
	return header, rows, nil
}

func readBeams(handle *os.File) (string, []PingPacket, error) {
	scanner := bufio.NewScanner(handle)
	scanner.Buffer(make([]byte, 1024*1024), 8*1024*1024)
	header := ""
	index := map[string]int{}
	pings := []PingPacket{}
	lineNo := 0
	for scanner.Scan() {
		lineNo++
		line := strings.TrimSuffix(scanner.Text(), "\r")
		if strings.TrimSpace(line) == "" {
			continue
		}
		if header == "" {
			header = line
			fields := splitLine(line)
			if len(fields) != 7 || fields[0] != "t" || fields[1] != "line_id" || fields[2] != "ping_id" ||
				fields[3] != "beam_id" || fields[4] != "across_m" || fields[5] != "along_m" || fields[6] != "depth_m" {
				return "", nil, fmt.Errorf("line %d: unexpected header %q", lineNo, line)
			}
			continue
		}
		fields := splitLine(line)
		if len(fields) != 7 {
			return "", nil, fmt.Errorf("line %d: expected 7 fields, got %d", lineNo, len(fields))
		}
		ms, err := parseTimeMs(fields[0])
		if err != nil {
			return "", nil, fmt.Errorf("line %d: %w", lineNo, err)
		}
		key := fields[1] + "/" + fields[2]
		if position, ok := index[key]; ok {
			if pings[position].EventMs != ms {
				return "", nil, fmt.Errorf("line %d: ping time mismatch for %s", lineNo, key)
			}
			pings[position].Raw = append(pings[position].Raw, line)
			continue
		}
		index[key] = len(pings)
		pings = append(pings, PingPacket{EventMs: ms, Key: key, Raw: []string{line}})
	}
	if err := scanner.Err(); err != nil {
		return "", nil, err
	}
	if header == "" {
		return "", nil, errors.New("empty file")
	}
	sort.SliceStable(pings, func(i, j int) bool { return pings[i].EventMs < pings[j].EventMs })
	return header, pings, nil
}

func sha256Hex(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}
