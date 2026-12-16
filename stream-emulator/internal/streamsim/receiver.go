package streamsim

import (
	"math"
	"sort"
	"time"
)

// LateRecord describes one packet that arrived after the channel watermark had
// already passed its event time (or after an event with the same time was
// committed). Late packets are audited and dropped from the primary replay.
type LateRecord struct {
	Channel       string `json:"channel"`
	EventMs       int64  `json:"event_ms"`
	EventUtc      string `json:"event_utc"`
	ArrivalMs     int64  `json:"arrival_ms"`
	EventOffsetMs int64  `json:"event_offset_ms"`
	ArrivalOffset int64  `json:"arrival_offset_ms"`
	Key           string `json:"key,omitempty"`
	Reason        string `json:"reason"`
}

type LostRecord struct {
	EventMs  int64  `json:"event_ms"`
	EventUtc string `json:"event_utc"`
	Key      string `json:"key,omitempty"`
	Reason   string `json:"reason"`
}

type ChannelReport struct {
	Channel         string       `json:"channel"`
	PacketsSent     int          `json:"packets_sent"`
	TransportLost   int          `json:"transport_lost"`
	Delivered       int          `json:"delivered"`
	LateDropped     int          `json:"late_dropped"`
	PacketsCommit   int          `json:"packets_committed"`
	LossRate        float64      `json:"loss_rate"`
	DelayMinMs      int64        `json:"delay_min_ms"`
	DelayMaxMs      int64        `json:"delay_max_ms"`
	ReorderWindowMs int64        `json:"reorder_window_ms"`
	LostPackets     []LostRecord `json:"lost_packets"`
	LateMessages    []LateRecord `json:"late_messages"`
}

func formatUtcMs(ms int64) string {
	return time.UnixMilli(ms).UTC().Format(timeLayout)
}

type ChannelReceiver struct {
	channel        string
	windowMs       int64
	streamStartMs  int64
	pending        map[int64][]Packet
	committed      []Packet
	late           []LateRecord
	hasMax         bool
	maxEventMs     int64
	hasCommitted   bool
	maxCommittedMs int64
	delivered      int
}

func NewChannelReceiver(channel string, windowMs int64, streamStartMs int64) *ChannelReceiver {
	return &ChannelReceiver{
		channel:       channel,
		windowMs:      windowMs,
		streamStartMs: streamStartMs,
		pending:       map[int64][]Packet{},
	}
}

func (r *ChannelReceiver) recordLate(pkt Packet, arrivalMs int64, reason string) {
	r.late = append(r.late, LateRecord{
		Channel:       r.channel,
		EventMs:       pkt.EventMs,
		EventUtc:      formatUtcMs(pkt.EventMs),
		ArrivalMs:     arrivalMs,
		EventOffsetMs: pkt.EventMs - r.streamStartMs,
		ArrivalOffset: arrivalMs - r.streamStartMs,
		Key:           pkt.Key,
		Reason:        reason,
	})
}

// Receive applies the late-message policy:
//
//  1. A packet whose event time is at or below the last committed event is
//     late: it is logged and dropped.
//  2. A packet whose event time is older than the current watermark
//     (maxSeenEvent - reorderWindow) is late: it is logged and dropped.
//  3. Otherwise the packet is inserted into the reorder buffer, the watermark
//     advances, and every buffered packet at or below the watermark is
//     committed in ascending event-time order.
func (r *ChannelReceiver) Receive(pkt Packet, arrivalMs int64) {
	r.delivered++
	if r.hasCommitted && pkt.EventMs <= r.maxCommittedMs {
		r.recordLate(pkt, arrivalMs, "event_at_or_before_committed")
		return
	}
	if r.hasMax && pkt.EventMs < r.maxEventMs-r.windowMs {
		r.recordLate(pkt, arrivalMs, "older_than_watermark")
		return
	}
	r.pending[pkt.EventMs] = append(r.pending[pkt.EventMs], pkt)
	if !r.hasMax || pkt.EventMs > r.maxEventMs {
		r.hasMax = true
		r.maxEventMs = pkt.EventMs
	}
	r.flushUpTo(r.maxEventMs - r.windowMs)
}

func (r *ChannelReceiver) flushUpTo(watermarkMs int64) {
	if len(r.pending) == 0 {
		return
	}
	keys := make([]int64, 0, len(r.pending))
	for eventMs := range r.pending {
		if eventMs <= watermarkMs {
			keys = append(keys, eventMs)
		}
	}
	if len(keys) == 0 {
		return
	}
	sort.Slice(keys, func(i, j int) bool { return keys[i] < keys[j] })
	for _, eventMs := range keys {
		packets := r.pending[eventMs]
		sort.SliceStable(packets, func(i, j int) bool { return packets[i].Seq < packets[j].Seq })
		for _, pkt := range packets {
			r.committed = append(r.committed, pkt)
			r.hasCommitted = true
			r.maxCommittedMs = eventMs
		}
		delete(r.pending, eventMs)
	}
}

// Close flushes all remaining buffered packets in event-time order.
func (r *ChannelReceiver) Close() {
	r.flushUpTo(math.MaxInt64)
}

type delivery struct {
	packet    Packet
	arrivalMs int64
}

func simulateChannel(
	channel string,
	packets []Packet,
	lossRate float64,
	delayMinMs int64,
	delayMaxMs int64,
	windowMs int64,
	streamStartMs int64,
	rng *PRNG,
) ([]Packet, ChannelReport, []LateRecord) {
	deliveries := make([]delivery, 0, len(packets))
	lost := make([]LostRecord, 0)
	for _, pkt := range packets {
		if rng.Float64() < lossRate {
			lost = append(lost, LostRecord{
				EventMs:  pkt.EventMs,
				EventUtc: formatUtcMs(pkt.EventMs),
				Key:      pkt.Key,
				Reason:   "packet_loss",
			})
			continue
		}
		delay := rng.IntRange(delayMinMs, delayMaxMs)
		deliveries = append(deliveries, delivery{packet: pkt, arrivalMs: pkt.EventMs + delay})
	}
	sort.SliceStable(deliveries, func(i, j int) bool {
		if deliveries[i].arrivalMs != deliveries[j].arrivalMs {
			return deliveries[i].arrivalMs < deliveries[j].arrivalMs
		}
		return deliveries[i].packet.Seq < deliveries[j].packet.Seq
	})
	receiver := NewChannelReceiver(channel, windowMs, streamStartMs)
	for _, item := range deliveries {
		receiver.Receive(item.packet, item.arrivalMs)
	}
	receiver.Close()
	report := ChannelReport{
		Channel:         channel,
		PacketsSent:     len(packets),
		TransportLost:   len(lost),
		Delivered:       receiver.delivered,
		LateDropped:     len(receiver.late),
		PacketsCommit:   len(receiver.committed),
		LossRate:        lossRate,
		DelayMinMs:      delayMinMs,
		DelayMaxMs:      delayMaxMs,
		ReorderWindowMs: windowMs,
		LostPackets:     lost,
		LateMessages:    receiver.late,
	}
	return receiver.committed, report, receiver.late
}
