package modelruntime

import "github.com/lobehub/lobehub/go/pkg/js"

type numberRange struct{ min, max *float64 }

func between(low, high float64) numberRange { return numberRange{&low, &high} }

func (r numberRange) clamp(n float64) float64 {
	if r.min != nil {
		n = max(*r.min, n)
	}
	if r.max != nil {
		n = min(*r.max, n)
	}
	return n
}

// apply clamps a given number and turns null into undefined.
func (r numberRange) apply(value any) any {
	if n, ok := value.(float64); ok {
		return r.clamp(n)
	}
	return js.Undefined
}

type samplingRules struct {
	conflict, halveTemperature bool
	temperature, topP          numberRange
}

// resolveSampling is resolveParameters for temperature and top_p.
func resolveSampling(temperature, topP any, rules samplingRules) (any, any) {
	t, hasT := temperature.(float64)
	p, hasP := topP.(float64)
	outT, outP := js.Undefined, js.Undefined
	if hasT {
		if rules.halveTemperature {
			t /= 2
		}
		outT = rules.temperature.clamp(t)
	}
	if hasP && !(rules.conflict && hasT) {
		outP = rules.topP.clamp(p)
	}
	return outT, outP
}

// resolveModelSampling is resolveModelSamplingParameters: Claude 4 and later
// take one of the two, and the newest models take neither.
func resolveModelSampling(model string, temperature, topP any, halve bool) (any, any) {
	if omitsSamplingParams(model) {
		return js.Undefined, js.Undefined
	}
	return resolveSampling(temperature, topP, samplingRules{
		conflict: hasTemperatureTopPConflict(model), halveTemperature: halve,
	})
}
